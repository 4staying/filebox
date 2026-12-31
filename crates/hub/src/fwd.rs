use std::{collections::HashMap, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU8}}, time::{Duration, Instant}};
use axum::{extract::{State, WebSocketUpgrade, ws::{WebSocket, Message}}, http::{HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::any, Router};
use futures_util::{SinkExt, StreamExt};
use tokio::{io::{AsyncReadExt, AsyncWriteExt, DuplexStream}, sync::{oneshot, Semaphore, OwnedSemaphorePermit}};
use tokio_util::sync::CancellationToken;
use crate::{state::AppState, agent_registry::AgentStatus};
use filebox_protocol::{message::HubMessage, tunnel::{self, Frame}, tunnel_mux};

mod rewrite;
mod body;
mod proxy;
mod pool;
mod lifecycle;
mod manifest;
mod mux;
#[cfg(test)]
mod tests;
pub use proxy::referer_fallback;
pub use mux::prewarm as prewarm_mux;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/_fwd/{agent}/{port}", any(proxy::proxy))
        .route("/_fwd/{agent}/{port}/", any(proxy::proxy))
        .route("/_fwd/{agent}/{port}/{*rest}", any(proxy::proxy))
        .layer(axum::extract::DefaultBodyLimit::disable())
}

struct Generation { cancel: CancellationToken, limit: Arc<Semaphore> }
struct Ticket {
    agent: String, generation: u64, expires: Instant, port: u16,
    tx: oneshot::Sender<Result<WebSocket, StatusCode>>,
}
#[derive(Default)]
pub struct TunnelStore {
    tickets: Mutex<HashMap<String, Ticket>>,
    mux_tickets: Mutex<HashMap<String, mux::MuxTicket>>,
    generations: Mutex<HashMap<(String, u64), Generation>>,
    mux_pools: Mutex<HashMap<(String, u64), Arc<mux::MuxPool>>>,
    idle: Mutex<HashMap<(String, u16), Vec<pool::Idle>>>,
    active: Mutex<HashMap<String, lifecycle::Active>>,
    session_watchers: Mutex<HashMap<String, (u64, u64, CancellationToken)>>,
}
impl TunnelStore {
    pub fn disconnect(&self, agent: &str, generation: u64) {
        if let Some(entry) = self.generations.lock().unwrap().remove(&(agent.into(), generation)) { entry.cancel.cancel(); }
        self.mux_pools.lock().unwrap().remove(&(agent.into(), generation));
        self.tickets.lock().unwrap().retain(|_, t| t.agent != agent || t.generation != generation);
        self.mux_tickets.lock().unwrap().retain(|_, t| t.agent != agent || t.generation != generation);
        self.idle.lock().unwrap().retain(|(id, _), _| id != agent);
    }
    pub fn fail(&self, ticket: &str, agent: &str, generation: u64, code: &str) -> Option<u16> {
        {
            let mut tickets = self.tickets.lock().unwrap();
            if tickets.get(ticket).is_some_and(|t| t.agent == agent && t.generation == generation) {
                let ticket = tickets.remove(ticket)?;
                let status = if code == "port_not_trusted" { StatusCode::FORBIDDEN } else { StatusCode::BAD_GATEWAY };
                let _ = ticket.tx.send(Err(status));
                return Some(ticket.port);
            }
        }
        let mut mux_tickets = self.mux_tickets.lock().unwrap();
        if mux_tickets.get(ticket).is_some_and(|t| t.agent == agent && t.generation == generation) {
            if let Some(ticket) = mux_tickets.remove(ticket) {
                let _ = ticket.tx.send(Err(StatusCode::BAD_GATEWAY));
            }
        }
        None
    }
    fn take(&self, ticket: &str, agent: &str, generation: u64) -> Option<Ticket> {
        let mut tickets = self.tickets.lock().unwrap();
        if !tickets.get(ticket).is_some_and(|t| t.agent == agent && t.generation == generation && t.expires > Instant::now()) { return None; }
        tickets.remove(ticket)
    }
    fn take_mux(&self, ticket: &str, agent: &str, generation: u64) -> Option<mux::MuxTicket> {
        let mut tickets = self.mux_tickets.lock().unwrap();
        if !tickets.get(ticket).is_some_and(|t| t.agent == agent && t.generation == generation && t.expires > Instant::now()) { return None; }
        tickets.remove(ticket)
    }
    pub(super) fn mux_pool(&self, agent: &str, generation: u64) -> Arc<mux::MuxPool> {
        self.mux_pools
            .lock()
            .unwrap()
            .entry((agent.into(), generation))
            .or_default()
            .clone()
    }
    pub(super) fn generation_and_mux_pool(&self, agent: &str, generation: u64) -> (CancellationToken, Arc<mux::MuxPool>) {
        let cancel = {
            let mut generations = self.generations.lock().unwrap();
            let entry = generations.entry((agent.into(), generation)).or_insert_with(|| Generation {
                cancel: CancellationToken::new(), limit: Arc::new(Semaphore::new(256)),
            });
            entry.cancel.clone()
        };
        let pool = self.mux_pool(agent, generation);
        (cancel, pool)
    }
}

struct TicketCleanup { store: Arc<TunnelStore>, ticket: String }
impl Drop for TicketCleanup {
    fn drop(&mut self) { self.store.tickets.lock().unwrap().remove(&self.ticket); }
}

pub async fn data_socket(State(state): State<AppState>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    let Some(ticket) = headers.get("x-filebox-ticket").and_then(|h| h.to_str().ok()) else { return StatusCode::UNAUTHORIZED.into_response(); };
    let Some(agent) = headers.get("x-filebox-agent").and_then(|h| h.to_str().ok()) else { return StatusCode::UNAUTHORIZED.into_response(); };
    let connection_id = {
        let inner = state.inner.read().await;
        let Some(connection) = inner.agents.get(agent).filter(|a| a.status != AgentStatus::Offline) else { return StatusCode::UNAUTHORIZED.into_response(); };
        if ticket.starts_with(filebox_protocol::session_manager::TICKET_PREFIX) {
            return connection.session_pool.upgrade(ticket, ws);
        }
        connection.connection_id
    };
    if let Some(pending) = state.tunnels.take_mux(ticket, agent, connection_id) {
        return ws.max_message_size(tunnel_mux::MUX_MAX_WS_MESSAGE)
            .max_frame_size(tunnel_mux::MUX_MAX_WS_MESSAGE)
            .write_buffer_size(512 * 1024)
            .on_upgrade(move |socket| async move { let _ = pending.tx.send(Ok(socket)); });
    }
    let Some(pending) = state.tunnels.take(ticket, agent, connection_id) else { return StatusCode::UNAUTHORIZED.into_response(); };
    ws.max_message_size(tunnel::MAX_WS_MESSAGE)
        .max_frame_size(tunnel::MAX_WS_MESSAGE)
        .write_buffer_size(512 * 1024)
        .on_upgrade(move |socket| async move { let _ = pending.tx.send(Ok(socket)); })
}

struct Opened {
    affinity: Option<mux::Affinity>,
    pub stream: mux::TunnelIo,
    pub cancel: CancellationToken,
    pub reset_code: Arc<AtomicU8>,
    pub received_any_data: Arc<AtomicBool>,
}

async fn open(state: &AppState, agent: &str, port: u16) -> Result<Opened, StatusCode> {
    let (generation, use_mux, generation_cancel, cancel, limit) = {
        let inner = state.inner.read().await;
        let connection = inner.agents.get(agent).ok_or(StatusCode::NOT_FOUND)?;
        if !connection.capabilities.port_forward || !connection.forwards.iter().any(|f| f.port == port) { return Err(StatusCode::NOT_FOUND); }
        if connection.forwards.iter().any(|f| f.port == port && !f.trusted) { return Err(StatusCode::FORBIDDEN); }
        if connection.status == AgentStatus::Offline { return Err(StatusCode::SERVICE_UNAVAILABLE); }
        let generation = connection.connection_id;
        let use_mux = connection.capabilities.tunnel_mux;
        let (gen_cancel, child_cancel, limit) = {
            let mut generations = state.tunnels.generations.lock().unwrap();
            let entry = generations.entry((agent.into(), generation)).or_insert_with(|| Generation {
                cancel: CancellationToken::new(), limit: Arc::new(Semaphore::new(256)),
            });
            (entry.cancel.clone(), entry.cancel.child_token(), entry.limit.clone())
        };
        (generation, use_mux, gen_cancel, child_cancel, limit)
    };
    if limit.available_permits() == 0 { state.tunnels.evict_idle(agent); }
    let permit = admission(limit, &cancel).await?;

    if use_mux {
        // Re-check forward presence after potentially waiting on admission.
        {
            let inner = state.inner.read().await;
            let connection = inner.agents.get(agent).filter(|a| a.connection_id == generation && a.status != AgentStatus::Offline).ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
            if !connection.forwards.iter().any(|f| f.port == port) { return Err(StatusCode::NOT_FOUND); }
            if connection.pending_forwards.as_ref().is_some_and(|(_, forwards)| !forwards.iter().any(|f| f.port == port)) { return Err(StatusCode::NOT_FOUND); }
        }
        let (stream, affinity) = mux::open_stream(state, agent, generation, port, cancel.clone(), generation_cancel, permit).await?;
        let reset_code = stream.reset_code.clone();
        let received_any_data = stream.received_any_data.clone();
        return Ok(Opened { affinity: Some(affinity), stream: mux::TunnelIo::Mux(stream), cancel, reset_code, received_any_data });
    }

    let inner = state.inner.read().await;
    let connection = inner.agents.get(agent).filter(|a| a.connection_id == generation && a.status != AgentStatus::Offline).ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    if !connection.forwards.iter().any(|f| f.port == port) { return Err(StatusCode::NOT_FOUND); }
    if connection.pending_forwards.as_ref().is_some_and(|(_, forwards)| !forwards.iter().any(|f| f.port == port)) { return Err(StatusCode::NOT_FOUND); }
    let ticket = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    state.tunnels.tickets.lock().unwrap().insert(ticket.clone(), Ticket {
        agent: agent.into(), generation: connection.connection_id, port,
        expires: Instant::now() + Duration::from_secs(300), tx,
    });
    let _cleanup = TicketCleanup { store: state.tunnels.clone(), ticket: ticket.clone() };
    if !inner.agents.send_to_agent(agent, HubMessage::TunnelOpen { ticket, port, compression: true }) { return Err(StatusCode::SERVICE_UNAVAILABLE); }
    drop(inner);
    let mut socket = tokio::select! {
        _ = cancel.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
        result = tokio::time::timeout(Duration::from_secs(300), rx) => result.map_err(|_| StatusCode::GATEWAY_TIMEOUT)?.map_err(|_| StatusCode::BAD_GATEWAY)??,
    };
    let ready = tokio::time::timeout(Duration::from_secs(300), socket.recv()).await;
    if !matches!(ready, Ok(Some(Ok(Message::Binary(ref data)))) if tunnel::decode_frame(data, true).is_ok_and(|(kind, _)| kind == Frame::Ready)) { return Err(StatusCode::BAD_GATEWAY); }
    let (stream, peer) = tokio::io::duplex(1024 * 1024);
    let bridge_cancel = cancel.clone();
    tokio::spawn(async move {
        if bridge(socket, peer, bridge_cancel.clone(), permit).await.is_err() { bridge_cancel.cancel(); }
    });
    Ok(Opened {
        affinity: None,
        stream: mux::TunnelIo::Legacy(stream),
        cancel,
        reset_code: Arc::new(AtomicU8::new(mux::RST_NONE)),
        received_any_data: Arc::new(AtomicBool::new(false)),
    })
}

async fn admission(limit: Arc<Semaphore>, cancel: &CancellationToken) -> Result<OwnedSemaphorePermit, StatusCode> {
    tokio::select! {
        _ = cancel.cancelled() => Err(StatusCode::SERVICE_UNAVAILABLE),
        permit = tokio::time::timeout(Duration::from_secs(30), limit.acquire_owned()) => permit.map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?.map_err(|_| StatusCode::SERVICE_UNAVAILABLE),
    }
}

async fn bridge(socket: WebSocket, stream: DuplexStream, cancel: CancellationToken, _permit: OwnedSemaphorePermit) -> std::io::Result<()> {
    let (sink, mut source) = socket.split();
    let sink = Arc::new(tokio::sync::Mutex::new(sink));
    let (mut read, mut write) = tokio::io::split(stream);
    let send = async {
        let mut buffer = vec![0; tunnel::MAX_DATA_CHUNK];
        let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
        loop {
            let count = tokio::select! {
                result = read.read(&mut buffer) => result?,
                _ = heartbeat.tick() => {
                    tokio::time::timeout(Duration::from_secs(10), sink.lock().await.send(Message::Ping(Vec::new().into()))).await.map_err(std::io::Error::other)?.map_err(std::io::Error::other)?;
                    continue;
                }
            };
            let frame = if count == 0 { tunnel::encode_eof() } else { tunnel::encode_data(&buffer[..count], true).map_err(std::io::Error::other)? };
            tokio::time::timeout(Duration::from_secs(25), sink.lock().await.send(Message::Binary(frame.into()))).await.map_err(std::io::Error::other)?.map_err(std::io::Error::other)?;
            if count == 0 { return Ok::<_, std::io::Error>(()); }
        }
    };
    let receive = async {
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(45), source.next()).await.map_err(std::io::Error::other)?;
            match frame {
                Some(Ok(Message::Binary(data))) => match tunnel::decode_frame(&data, true).map_err(std::io::Error::other)? {
                    (Frame::Data, bytes) => write.write_all(&bytes).await?,
                    (Frame::Eof, _) => { write.shutdown().await?; return Ok::<_, std::io::Error>(()); }
                    _ => return Err(std::io::Error::other("Unexpected Ready")),
                },
                Some(Ok(Message::Ping(data))) => { tokio::time::timeout(Duration::from_secs(10), sink.lock().await.send(Message::Pong(data))).await.map_err(std::io::Error::other)?.map_err(std::io::Error::other)?; }
                Some(Ok(Message::Pong(_))) => {}
                _ => return Err(std::io::Error::other("Data socket closed")),
            }
        }
    };
    tokio::select! { _ = cancel.cancelled() => Ok(()), result = async { tokio::try_join!(send, receive) } => result.map(|_| ()) }
}
