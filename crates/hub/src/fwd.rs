use std::{collections::HashMap, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU8}}, time::{Duration, Instant}};
use axum::{extract::{State, WebSocketUpgrade, ws::{WebSocket, Message}}, http::{HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::any, Router};
use futures_util::{SinkExt, StreamExt};
use tokio::{io::{AsyncReadExt, AsyncWriteExt, DuplexStream}, sync::{oneshot, Semaphore, OwnedSemaphorePermit}};
use tokio_util::sync::CancellationToken;
use crate::{state::AppState, agent_registry::AgentStatus};
use filebox_protocol::{message::HubMessage, tunnel::{self, Frame}};

mod rewrite;
mod body;
mod proxy;
mod pool;
mod lifecycle;
mod manifest;
mod mux;
pub(crate) mod quic;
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

const STREAM_LIMIT: usize = 256;
const STREAM_RESERVE: usize = 16;

struct Generation {
    cancel: CancellationToken,
    limit: Arc<Semaphore>,
    ordinary: Arc<Semaphore>,
    applications: HashMap<u16, std::sync::Weak<Semaphore>>,
}

impl Default for Generation {
    fn default() -> Self {
        Self {
            cancel: CancellationToken::new(),
            limit: Arc::new(Semaphore::new(STREAM_LIMIT)),
            ordinary: Arc::new(Semaphore::new(STREAM_LIMIT - STREAM_RESERVE)),
            applications: HashMap::new(),
        }
    }
}
impl Generation {
    // A single forwarded application cannot consume every HTTP or streaming
    // slot. Waiters take this quota before acquiring either shared semaphore.
    fn application(&mut self, port: u16) -> Arc<Semaphore> {
        if let Some(slots) = self.applications.get(&port).and_then(|s| s.upgrade()) {
            return slots;
        }
        self.applications.retain(|_, s| s.strong_count() > 0);
        let slots = Arc::new(Semaphore::new(STREAM_LIMIT - 2 * STREAM_RESERVE));
        self.applications.insert(port, Arc::downgrade(&slots));
        slots
    }
}

struct Ticket {
    agent: String, generation: u64, expires: Instant, port: u16,
    tx: oneshot::Sender<Result<WebSocket, StatusCode>>,
}
#[derive(Default)]
pub struct TunnelStore {
    quic: std::sync::OnceLock<Arc<quic::Listener>>,
    tickets: Mutex<HashMap<String, Ticket>>,
    mux_tickets: Mutex<HashMap<String, mux::MuxTicket>>,
    generations: Mutex<HashMap<(String, u64), Generation>>,
    mux_pools: Mutex<HashMap<(String, u64, mux::Group), Arc<mux::MuxPool>>>,
    idle: Mutex<HashMap<(String, u16), Vec<pool::Idle>>>,
    // Bounded route hints; never retain request paths, queries or bodies.
    streaming: Mutex<HashMap<(String, u64), HashMap<(u16, [u8; 32]), Instant>>>,
    active: Mutex<HashMap<String, lifecycle::Active>>,
    session_watchers: Mutex<HashMap<String, (u64, u64, CancellationToken)>>,
}
impl TunnelStore {
    pub fn disconnect(&self, agent: &str, generation: u64) {
        if let Some(q) = self.quic.get() { q.disconnect(agent, generation); }
        if let Some(entry) = self.generations.lock().unwrap().remove(&(agent.into(), generation)) { entry.cancel.cancel(); }
        self.streaming.lock().unwrap().remove(&(agent.into(), generation));
        self.mux_pools.lock().unwrap().retain(|(id, gen, _), _| id != agent || *gen != generation);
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
                let _ = ticket.tx.send(Err(if code == "lane_gone" { StatusCode::GONE } else { StatusCode::BAD_GATEWAY }));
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
    fn mux_pool(&self, agent: &str, generation: u64, group: mux::Group) -> Arc<mux::MuxPool> {
        self.mux_pools
            .lock()
            .unwrap()
            .entry((agent.into(), generation, group))
            .or_default()
            .clone()
    }
    fn generation_and_mux_pool(&self, agent: &str, generation: u64, group: mux::Group) -> (CancellationToken, Arc<mux::MuxPool>) {
        let cancel = {
            let mut generations = self.generations.lock().unwrap();
            let entry = generations.entry((agent.into(), generation)).or_default();
            entry.cancel.clone()
        };
        let pool = self.mux_pool(agent, generation, group);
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
        connection.forward_generation
    };
    if let Some(pending) = state.tunnels.take_mux(ticket, agent, connection_id) {
        return ws.max_message_size(filebox_protocol::tunnel_resume::MAX_MESSAGE)
            .max_frame_size(filebox_protocol::tunnel_resume::MAX_MESSAGE)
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

// A request may sit in admission, lane repair or a keep-alive pool across
// a registration change. Only a resumed forwarding generation may continue.
fn current_target(
    peer: Option<&crate::agent_registry::AgentConnection>, generation: u64, port: u16,
) -> Result<&crate::agent_registry::AgentConnection, StatusCode> {
    let peer = peer.ok_or(StatusCode::NOT_FOUND)?;
    if peer.forward_generation != generation || peer.status == AgentStatus::Offline {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    if !peer.capabilities.port_forward { return Err(StatusCode::NOT_FOUND); }
    let allowed = |entries: &[filebox_protocol::forwards::ForwardConfig]| {
        let entry = entries.iter().find(|f| f.port == port).ok_or(StatusCode::NOT_FOUND)?;
        if entry.trusted { Ok(()) } else { Err(StatusCode::FORBIDDEN) }
    };
    allowed(&peer.forwards)?;
    if let Some((_, desired)) = &peer.pending_forwards { allowed(desired)?; }
    Ok(peer)
}

async fn open(state: &AppState, agent: &str, generation: u64, port: u16, streaming: bool) -> Result<Opened, StatusCode> {
    let (use_mux, generation_cancel, cancel, limit, ordinary, app) = {
        let inner = state.inner.read().await;
        let connection = current_target(inner.agents.get(agent), generation, port)?;
        let use_mux = connection.capabilities.tunnel_mux;
        let (gen_cancel, child_cancel, limit, ordinary, app) = {
            let mut generations = state.tunnels.generations.lock().unwrap();
            let entry = generations.entry((agent.into(), generation)).or_default();
            let reserve = connection.forward_instance.is_some() && !streaming
                && matches!(mux::Group::select(connection.link,true,false), mux::Group::Ordinary(_));
            (entry.cancel.clone(), entry.cancel.child_token(), entry.limit.clone(),
                reserve.then(|| entry.ordinary.clone()), use_mux.then(|| entry.application(port)))
        };
        (use_mux, gen_cancel, child_cancel, limit, ordinary, app)
    };
    if limit.available_permits() == 0 || ordinary.as_ref().is_some_and(|s| s.available_permits() == 0) {
        state.tunnels.evict_idle(agent);
    }
    let application_permit = if let Some(app) = app {
        if app.available_permits() == 0 {
            let idle = state.tunnels.idle.lock().unwrap().remove(&(agent.to_owned(), port));
            drop(idle);
        }
        Some(admission(app, &cancel, None).await?.0)
    } else { None };
    let (permit, ordinary_permit) = admission(limit, &cancel, ordinary).await?;

    if use_mux {
        // Re-check forward presence after potentially waiting on admission.
        let selection = {
            let inner = state.inner.read().await;
            let connection = current_target(inner.agents.get(agent), generation, port)?;
            let group = mux::Group::select(connection.link, connection.forward_instance.is_some(), streaming);
            // Allocate under the registry read lock. A replaced registration
            // cannot recreate an orphan pool after disconnect has swept it.
            (group, state.tunnels.mux_pool(agent,generation,group), connection.forward_instance.is_some())
        };
        let (mut stream, affinity) = mux::open_stream(state, agent, generation, port, cancel.clone(), generation_cancel, permit, selection).await?;
        stream.ordinary_permit = ordinary_permit;
        stream.application_permit = application_permit;
        let reset_code = stream.reset_code.clone();
        let received_any_data = stream.received_any_data.clone();
        return Ok(Opened { affinity: Some(affinity), stream: mux::TunnelIo::Mux(stream), cancel, reset_code, received_any_data });
    }

    let inner = state.inner.read().await;
    let connection = current_target(inner.agents.get(agent), generation, port)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    state.tunnels.tickets.lock().unwrap().insert(ticket.clone(), Ticket {
        agent: agent.into(), generation: connection.forward_generation, port,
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

async fn admission(
    limit: Arc<Semaphore>, cancel: &CancellationToken, ordinary: Option<Arc<Semaphore>>,
) -> Result<(OwnedSemaphorePermit, Option<OwnedSemaphorePermit>), StatusCode> {
    // Take the class quota first. A waiting download never holds a global
    // slot or stands ahead of the streaming reserve in the semaphore FIFO.
    let acquire = async {
        let class = match ordinary {
            Some(slots) => Some(slots.acquire_owned().await?),
            None => None,
        };
        Ok::<_, tokio::sync::AcquireError>((limit.acquire_owned().await?, class))
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(StatusCode::SERVICE_UNAVAILABLE),
        result = tokio::time::timeout(Duration::from_secs(30), acquire) =>
            result.map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?.map_err(|_| StatusCode::SERVICE_UNAVAILABLE),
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
