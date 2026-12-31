//! Persistent multiplexed WebSocket tunnel lane for Agent-side web port forwarding.
//!
//! Eliminates per-request TCP+TLS+WebSocket handshakes by multiplexing many local
//! loopback TCP streams over a small set of long-lived `/ws/agent-data` lanes with:
//! - 0-RTT stream open (inbound `Data` frames arriving right after `Open` queue immediately),
//! - per-stream credit-based flow control with BDP window auto-tuning (1 MiB → 4 MiB),
//! - strict per-stream FIFO ordering with interactive-over-bulk priority and cross-stream
//!   round-robin fairness,
//! - zero-wait WebSocket frame coalescing (`feed` batch + single `flush`),
//! - per-stream parallel adaptive zstd compression and decompression.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, Notify, OwnedSemaphorePermit, Semaphore};
use tokio_tungstenite::tungstenite::Bytes;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::connect_async_with_config;

use filebox_protocol::tunnel_mux::{
    self, AdaptiveCompressor, MuxKind, MUX_HEADER_LEN, MUX_INITIAL_WINDOW,
    MUX_INTERACTIVE_THRESHOLD, MUX_MAX_DATA_CHUNK, MUX_MAX_WINDOW, MUX_MAX_WS_MESSAGE,
    RST_BUSY, RST_CLOSED, RST_DISABLED, RST_FLOW_CONTROL, RST_NOT_ALLOWED, RST_PORT_NOT_TRUSTED,
    RST_REFUSED,
};

use crate::trusted_ports::TrustedPorts;

type Error = Box<dyn std::error::Error + Send + Sync>;

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const READ_IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const WRITE_FLUSH_TIMEOUT: Duration = Duration::from_secs(25);
const DIAL_TIMEOUT: Duration = Duration::from_secs(5);
const COALESCE_MAX_FRAMES: usize = 16;
const COALESCE_MAX_BYTES: usize = 256 * 1024;
const PER_STREAM_QUEUE_CAP: usize = 4;
const INTERACTIVE_BURST_LIMIT: usize = 8;

/// Live forward-access policy evaluated on every multiplexed `Open`.
#[derive(Clone)]
pub struct ForwardPolicy {
    pub enabled: bool,
    pub trusted_ports: TrustedPorts,
    pub allowed_ports: Arc<RwLock<HashSet<u16>>>,
}

impl ForwardPolicy {
    fn check(&self, port: u16) -> Result<(), u8> {
        if !self.enabled {
            return Err(RST_DISABLED);
        }
        if !self.trusted_ports.allows(port) {
            return Err(RST_PORT_NOT_TRUSTED);
        }
        if !self.allowed_ports.read().unwrap().contains(&port) {
            return Err(RST_NOT_ALLOWED);
        }
        Ok(())
    }
}

enum InboundEvent {
    Data {
        compressed: bool,
        raw_frame: Bytes,
    },
    Fin,
}

struct StreamHandle {
    worker: tokio::task::AbortHandle,
    inbound_tx: mpsc::UnboundedSender<InboundEvent>,
    send_window: Arc<AtomicUsize>,
    send_window_notify: Arc<Notify>,
    recv_budget: Arc<AtomicUsize>,
    cancelled: Arc<AtomicBool>,
}

struct OutboundItem {
    message: Message,
    payload_len: usize,
    interactive: bool,
}

struct FairQueueState {
    queues: HashMap<u32, VecDeque<OutboundItem>>,
    interactive_ring: VecDeque<u32>,
    bulk_ring: VecDeque<u32>,
    enqueued: HashSet<u32>,
    interactive_streak: usize,
    closed: bool,
}

struct LaneOutbound {
    control_tx: mpsc::UnboundedSender<Message>,
    fair: Mutex<FairQueueState>,
    fair_notify: Notify,
    space_notify: Notify,
}

impl LaneOutbound {
    fn new() -> (Arc<Self>, mpsc::UnboundedReceiver<Message>) {
        let (control_tx, control_rx) = mpsc::unbounded_channel();
        let outbound = Arc::new(Self {
            control_tx,
            fair: Mutex::new(FairQueueState {
                queues: HashMap::new(),
                interactive_ring: VecDeque::new(),
                bulk_ring: VecDeque::new(),
                enqueued: HashSet::new(),
                interactive_streak: 0,
                closed: false,
            }),
            fair_notify: Notify::new(),
            space_notify: Notify::new(),
        });
        (outbound, control_rx)
    }

    fn send_control(&self, msg: Message) {
        let _ = self.control_tx.send(msg);
    }

    /// Drop unsent data on either a local or a peer-initiated reset.
    fn discard(&self, stream_id: u32) {
        let mut state = self.fair.lock().unwrap();
        if state.queues.remove(&stream_id).is_some() {
            state.enqueued.remove(&stream_id);
            self.space_notify.notify_waiters();
        }
    }

    fn send_rst(&self, stream_id: u32, code: u8) {
        self.discard(stream_id);
        let _ = self
            .control_tx
            .send(Message::Binary(tunnel_mux::encode_rst(stream_id, code).into()));
    }

    fn close(&self) {
        let mut state = self.fair.lock().unwrap();
        state.closed = true;
        state.queues.clear();
        state.interactive_ring.clear();
        state.bulk_ring.clear();
        state.enqueued.clear();
        self.fair_notify.notify_waiters();
        self.space_notify.notify_waiters();
    }

    async fn enqueue_stream_item(
        &self,
        stream_id: u32,
        message: Message,
        payload_len: usize,
        interactive: bool,
        cancelled: &AtomicBool,
    ) -> bool {
        let mut message = Some(message);
        loop {
            if cancelled.load(Ordering::Acquire) {
                return false;
            }
            let notified = self.space_notify.notified();
            {
                let mut state = self.fair.lock().unwrap();
                if state.closed || cancelled.load(Ordering::Acquire) {
                    return false;
                }
                let is_interactive = {
                    let q = state.queues.entry(stream_id).or_default();
                    if q.len() >= PER_STREAM_QUEUE_CAP {
                        None
                    } else {
                        q.push_back(OutboundItem {
                            message: message.take().unwrap(),
                            payload_len,
                            interactive,
                        });
                        Some(q.front().is_some_and(|i| i.interactive))
                    }
                };
                if let Some(is_interactive) = is_interactive {
                    if state.enqueued.insert(stream_id) {
                        if is_interactive {
                            state.interactive_ring.push_back(stream_id);
                        } else {
                            state.bulk_ring.push_back(stream_id);
                        }
                    }
                    self.fair_notify.notify_one();
                    return true;
                }
            }
            notified.await;
        }
    }

    fn enqueue_fin(&self, stream_id: u32) {
        let mut state = self.fair.lock().unwrap();
        if state.closed {
            return;
        }
        let is_interactive = {
            let q = state.queues.entry(stream_id).or_default();
            q.push_back(OutboundItem {
                message: Message::Binary(tunnel_mux::encode_fin(stream_id).into()),
                payload_len: 0,
                interactive: true,
            });
            q.front().is_some_and(|i| i.interactive)
        };
        if state.enqueued.insert(stream_id) {
            if is_interactive {
                state.interactive_ring.push_back(stream_id);
            } else {
                state.bulk_ring.push_back(stream_id);
            }
        }
        self.fair_notify.notify_one();
    }

    fn try_pop_data(&self) -> Option<(Message, usize)> {
        let mut state = self.fair.lock().unwrap();
        loop {
            let prefer_interactive = !state.interactive_ring.is_empty()
                && (state.bulk_ring.is_empty()
                    || state.interactive_streak < INTERACTIVE_BURST_LIMIT);

            let stream_id = if prefer_interactive {
                state.interactive_streak += 1;
                state.interactive_ring.pop_front()
            } else if let Some(id) = state.bulk_ring.pop_front() {
                state.interactive_streak = 0;
                Some(id)
            } else if let Some(id) = state.interactive_ring.pop_front() {
                Some(id)
            } else {
                return None;
            }?;

            let Some(q) = state.queues.get_mut(&stream_id) else {
                state.enqueued.remove(&stream_id);
                continue;
            };
            let Some(item) = q.pop_front() else {
                state.queues.remove(&stream_id);
                state.enqueued.remove(&stream_id);
                continue;
            };

            let next_interactive = q.front().map(|next| next.interactive);
            if let Some(is_interactive) = next_interactive {
                if is_interactive {
                    state.interactive_ring.push_back(stream_id);
                } else {
                    state.bulk_ring.push_back(stream_id);
                }
            } else {
                state.queues.remove(&stream_id);
                state.enqueued.remove(&stream_id);
            }
            self.space_notify.notify_waiters();
            return Some((item.message, item.payload_len.max(16)));
        }
    }
}

pub async fn run_lane(
    url: String,
    agent: String,
    ticket: String,
    compression: bool,
    policy: ForwardPolicy,
    admission: Arc<Semaphore>,
    bandwidth: Arc<crate::connection::SessionBandwidth>,
) -> Result<(), Error> {
    let mut request = url.into_client_request()?;
    request.headers_mut().insert("x-filebox-ticket", ticket.parse()?);
    request.headers_mut().insert("x-filebox-agent", agent.parse()?);

    let config = WebSocketConfig::default()
        .max_message_size(Some(MUX_MAX_WS_MESSAGE))
        .max_frame_size(Some(MUX_MAX_WS_MESSAGE))
        .write_buffer_size(512 * 1024)
        .read_buffer_size(512 * 1024);

    let (mut socket, _) = tokio::time::timeout(
        Duration::from_secs(30),
        connect_async_with_config(request, Some(config), true),
    )
    .await??;

    tokio::time::timeout(
        Duration::from_secs(10),
        socket.send(Message::Binary(tunnel_mux::encode_lane_ready().into())),
    )
    .await??;

    let (mut sink, mut source) = socket.split();
    let (outbound, mut control_rx) = LaneOutbound::new();
    let streams: Arc<Mutex<HashMap<u32, StreamHandle>>> = Arc::new(Mutex::new(HashMap::new()));

    // Writer loop: drains control first, then fair-scheduled data frames, coalescing
    // immediately-available frames into a single `flush()` with zero artificial delay.
    let writer_outbound = outbound.clone();
    let writer = async move {
        let mut heartbeat = tokio::time::interval(HEARTBEAT_INTERVAL);
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        heartbeat.tick().await; // consume initial immediate tick

        loop {
            let first = if let Ok(msg) = control_rx.try_recv() {
                (msg, 32usize)
            } else if let Some(item) = writer_outbound.try_pop_data() {
                item
            } else {
                let notified = writer_outbound.fair_notify.notified();
                if let Some(item) = writer_outbound.try_pop_data() {
                    item
                } else {
                    tokio::select! {
                        biased;
                        msg = control_rx.recv() => match msg {
                            Some(msg) => (msg, 32usize),
                            None => return Ok::<_, Error>(()),
                        },
                        _ = notified => match writer_outbound.try_pop_data() {
                            Some(item) => item,
                            None => continue,
                        },
                        _ = heartbeat.tick() => {
                            (Message::Ping(Bytes::new()), 16usize)
                        }
                    }
                }
            };

            let (first_msg, mut batch_bytes) = first;
            let mut batch_frames = 1usize;
            sink.feed(first_msg).await?;

            while batch_frames < COALESCE_MAX_FRAMES && batch_bytes < COALESCE_MAX_BYTES {
                if let Ok(msg) = control_rx.try_recv() {
                    batch_bytes += 32;
                    batch_frames += 1;
                    sink.feed(msg).await?;
                } else if let Some((msg, size)) = writer_outbound.try_pop_data() {
                    batch_bytes += size;
                    batch_frames += 1;
                    sink.feed(msg).await?;
                } else {
                    break;
                }
            }

            if batch_bytes >= 1024 { bandwidth.foreground(batch_bytes); }
            tokio::time::timeout(WRITE_FLUSH_TIMEOUT, sink.flush()).await??;
        }
    };

    // Reader loop: O(1) header dispatch without decompressing or blocking on slow streams.
    let reader_outbound = outbound.clone();
    let reader_streams = streams.clone();
    let reader = async move {
        // A main-socket reconnect can abort run_lane without running its
        // epilogue. Own the local TCP tasks here so even a silent service
        // cannot keep its stream and admission permit across registrations.
        let mut workers = tokio::task::JoinSet::new();
        loop {
            let frame = tokio::time::timeout(READ_IDLE_TIMEOUT, source.next()).await?;
            match frame {
                Some(Ok(Message::Binary(raw))) => {
                    let (header, payload) = tunnel_mux::decode_header(&raw, compression)?;
                    match header.kind {
                        MuxKind::Open => {
                            while workers.try_join_next().is_some() {}
                            let port = tunnel_mux::decode_open_port(payload)?;
                            if let Err(code) = policy.check(port) {
                                reader_outbound.send_rst(header.stream_id, code);
                                continue;
                            }
                            let Ok(permit) = admission.clone().try_acquire_owned() else {
                                reader_outbound.send_rst(header.stream_id, RST_BUSY);
                                continue;
                            };
                            let (inbound_tx, inbound_rx) = mpsc::unbounded_channel();
                            let send_window = Arc::new(AtomicUsize::new(MUX_INITIAL_WINDOW as usize));
                            let send_window_notify = Arc::new(Notify::new());
                            let recv_budget = Arc::new(AtomicUsize::new(MUX_INITIAL_WINDOW as usize));
                            let cancelled = Arc::new(AtomicBool::new(false));
                            {
                                let mut map = reader_streams.lock().unwrap();
                                if map.contains_key(&header.stream_id) {
                                    reader_outbound.send_rst(header.stream_id, RST_CLOSED);
                                    continue;
                                }
                                let worker = workers.spawn(run_stream(
                                    header.stream_id, port, compression, inbound_rx,
                                    send_window.clone(), send_window_notify.clone(),
                                    recv_budget.clone(), cancelled.clone(),
                                    reader_outbound.clone(), reader_streams.clone(), permit,
                                ));
                                map.insert(header.stream_id, StreamHandle {
                                    worker, inbound_tx, send_window, send_window_notify, recv_budget, cancelled,
                                });
                            }
                        }
                        MuxKind::Data => {
                            let len = payload.len();
                            if len == 0 {
                                continue;
                            }
                            let flow_violation = {
                                let map = reader_streams.lock().unwrap();
                                if let Some(handle) = map.get(&header.stream_id) {
                                    // Both peers account flow control in exact wire payload bytes
                                    // (`frame.len() - MUX_HEADER_LEN`), so the reader loop enforces
                                    // strict RAM bounds in O(1) without decompressing.
                                    let prev = handle.recv_budget.fetch_update(
                                        Ordering::AcqRel,
                                        Ordering::Acquire,
                                        |cur| cur.checked_sub(len),
                                    );
                                    if prev.is_err() {
                                        handle.cancelled.store(true, Ordering::Release);
                                        handle.worker.abort();
                                        true
                                    } else {
                                        let _ = handle.inbound_tx.send(InboundEvent::Data {
                                            compressed: header.is_compressed(),
                                            raw_frame: raw,
                                        });
                                        false
                                    }
                                } else {
                                    false
                                }
                            };
                            if flow_violation {
                                reader_streams.lock().unwrap().remove(&header.stream_id);
                                reader_outbound.send_rst(header.stream_id, RST_FLOW_CONTROL);
                            }
                        }
                        MuxKind::Fin => {
                            let map = reader_streams.lock().unwrap();
                            if let Some(handle) = map.get(&header.stream_id) {
                                let _ = handle.inbound_tx.send(InboundEvent::Fin);
                            }
                        }
                        MuxKind::Rst => {
                            if let Some(handle) = reader_streams.lock().unwrap().remove(&header.stream_id) {
                                handle.cancelled.store(true, Ordering::Release);
                                // RST terminates both halves, even after FIN or
                                // while a local write is blocked on a slow service.
                                handle.worker.abort();
                                reader_outbound.discard(header.stream_id);
                            }
                        }
                        MuxKind::WindowUpdate => {
                            let inc = tunnel_mux::decode_window_increment(payload)?;
                            let map = reader_streams.lock().unwrap();
                            if let Some(handle) = map.get(&header.stream_id) {
                                handle.send_window.fetch_add(inc as usize, Ordering::AcqRel);
                                handle.send_window_notify.notify_waiters();
                            }
                        }
                        MuxKind::LaneReady => {
                            return Err("Unexpected LaneReady from hub".into());
                        }
                    }
                }
                Some(Ok(Message::Ping(data))) => {
                    reader_outbound.send_control(Message::Pong(data));
                }
                Some(Ok(Message::Pong(_))) => {}
                Some(Ok(Message::Close(_))) | None => {
                    return Err("Mux data socket closed".into());
                }
                Some(Err(err)) => return Err(err.into()),
                Some(Ok(_)) => return Err("Unexpected non-binary mux frame".into()),
            }
        }
    };

    let result = tokio::select! {
        res = writer => res,
        res = reader => res,
    };

    // Tear down all streams belonging to this dead lane.
    outbound.close();
    let remaining: Vec<StreamHandle> = streams.lock().unwrap().drain().map(|(_, h)| h).collect();
    for handle in remaining {
        handle.cancelled.store(true, Ordering::Release);
        handle.worker.abort();
    }

    result
}

#[allow(clippy::too_many_arguments)]
async fn run_stream(
    stream_id: u32,
    port: u16,
    compression: bool,
    mut inbound_rx: mpsc::UnboundedReceiver<InboundEvent>,
    send_window: Arc<AtomicUsize>,
    send_window_notify: Arc<Notify>,
    recv_budget: Arc<AtomicUsize>,
    cancelled: Arc<AtomicBool>,
    outbound: Arc<LaneOutbound>,
    streams: Arc<Mutex<HashMap<u32, StreamHandle>>>,
    _permit: OwnedSemaphorePermit,
) {
    let tcp = match tokio::time::timeout(DIAL_TIMEOUT, crate::tunnel::dial(port)).await {
        Ok(Ok(stream)) => stream,
        _ => {
            streams.lock().unwrap().remove(&stream_id);
            outbound.send_rst(stream_id, RST_REFUSED);
            return;
        }
    };
    let _ = tcp.set_nodelay(true);
    let (mut tcp_read, mut tcp_write) = tcp.into_split();

    let tx_outbound = outbound.clone();
    let tx_cancelled = cancelled.clone();
    let tx_window_notify = send_window_notify.clone();
    let to_hub = async move {
        let mut buf = vec![0u8; MUX_MAX_DATA_CHUNK];
        let mut compressor = AdaptiveCompressor::new(compression);
        loop {
            if tx_cancelled.load(Ordering::Acquire) {
                return Err(());
            }
            // Wait for flow-control credit from Hub before reading more from local TCP.
            let budget = loop {
                if tx_cancelled.load(Ordering::Acquire) {
                    return Err(());
                }
                let avail = send_window.load(Ordering::Acquire);
                if avail > 0 {
                    break avail.min(MUX_MAX_DATA_CHUNK);
                }
                let notified = tx_window_notify.notified();
                if send_window.load(Ordering::Acquire) > 0 {
                    continue;
                }
                if tx_cancelled.load(Ordering::Acquire) {
                    return Err(());
                }
                notified.await;
            };

            let count = match tcp_read.read(&mut buf[..budget]).await {
                Ok(n) => n,
                Err(_) => return Err(()),
            };
            if count == 0 {
                tx_outbound.enqueue_fin(stream_id);
                return Ok(());
            }
            let frame = match compressor.encode_data(stream_id, &buf[..count]) {
                Ok(frame) => frame,
                Err(_) => return Err(()),
            };
            let wire_len = frame.len() - MUX_HEADER_LEN;
            send_window.fetch_sub(wire_len, Ordering::AcqRel);
            let interactive = count <= MUX_INTERACTIVE_THRESHOLD;
            if !tx_outbound
                .enqueue_stream_item(
                    stream_id,
                    Message::Binary(frame.into()),
                    wire_len,
                    interactive,
                    &tx_cancelled,
                )
                .await
            {
                return Err(());
            }
        }
    };

    let rx_outbound = outbound.clone();
    let rx_cancelled = cancelled.clone();
    let to_local = async move {
        let mut target_window = MUX_INITIAL_WINDOW as usize;
        let mut consumed_since_update = 0usize;
        let mut window_started = Instant::now();

        while let Some(event) = inbound_rx.recv().await {
            if rx_cancelled.load(Ordering::Acquire) {
                return Err(());
            }
            match event {
                InboundEvent::Data {
                    compressed,
                    raw_frame,
                } => {
                    let payload = &raw_frame[MUX_HEADER_LEN..];
                    let wire_charge = payload.len();
                    let write_res = if compressed {
                        match tunnel_mux::decompress_data(payload) {
                            Ok(decoded) => tcp_write.write_all(&decoded).await,
                            Err(_) => return Err(()),
                        }
                    } else {
                        tcp_write.write_all(payload).await
                    };
                    if write_res.is_err() {
                        return Err(());
                    }

                    consumed_since_update += wire_charge;
                    if consumed_since_update >= target_window / 2 {
                        let mut increment = consumed_since_update;
                        if window_started.elapsed() < Duration::from_millis(500)
                            && target_window < MUX_MAX_WINDOW as usize
                        {
                            let next_window = (target_window * 2).min(MUX_MAX_WINDOW as usize);
                            increment += next_window - target_window;
                            target_window = next_window;
                        }
                        recv_budget.fetch_add(increment, Ordering::AcqRel);
                        rx_outbound.send_control(Message::Binary(
                            tunnel_mux::encode_window_update(stream_id, increment as u32).into(),
                        ));
                        consumed_since_update = 0;
                        window_started = Instant::now();
                    }
                }
                InboundEvent::Fin => {
                    let _ = tcp_write.shutdown().await;
                    return Ok(());
                }
            }
        }
        Ok(())
    };

    let outcome = tokio::try_join!(to_hub, to_local);
    let was_cancelled = cancelled.swap(true, Ordering::AcqRel);
    send_window_notify.notify_waiters();
    streams.lock().unwrap().remove(&stream_id);
    if outcome.is_err() && !was_cancelled {
        outbound.send_rst(stream_id, RST_CLOSED);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn aborting_lane_releases_silent_loopback_stream_and_permit() {
        let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = local.local_addr().unwrap().port();
        let policy = ForwardPolicy {
            enabled: true,
            trusted_ports: TrustedPorts::Ranges(vec![(port, port)]),
            allowed_ports: Arc::new(RwLock::new(HashSet::from([port]))),
        };
        let limit = Arc::new(Semaphore::new(1));
        let task = tokio::spawn(run_lane(
            format!("ws://{}/ws/agent-data", hub.local_addr().unwrap()),
            "agent".into(), "ticket".into(), true, policy, limit.clone(),
            Arc::new(crate::connection::SessionBandwidth::new()),
        ));
        let mut lane = tokio_tungstenite::accept_async(hub.accept().await.unwrap().0).await.unwrap();
        assert!(matches!(lane.next().await, Some(Ok(Message::Binary(_)))));
        lane.send(Message::Binary(tunnel_mux::encode_open(1, port).into())).await.unwrap();
        let (mut half_closed, _) = tokio::time::timeout(Duration::from_secs(2), local.accept()).await.unwrap().unwrap();
        lane.send(Message::Binary(tunnel_mux::encode_fin(1).into())).await.unwrap();
        let mut byte = [0];
        assert_eq!(tokio::time::timeout(Duration::from_secs(1), half_closed.read(&mut byte)).await.unwrap().unwrap(), 0);
        // A FIN only closes one direction. A later reset must close the other
        // direction even when the service never sends any more bytes.
        assert_eq!(limit.available_permits(), 0);
        lane.send(Message::Binary(tunnel_mux::encode_rst(1, RST_CLOSED).into())).await.unwrap();
        let available = tokio::time::timeout(Duration::from_secs(1), limit.acquire()).await;
        drop(available.expect("reset did not release the half-closed stream").unwrap());

        lane.send(Message::Binary(tunnel_mux::encode_open(2, port).into())).await.unwrap();
        let (mut service, _) = tokio::time::timeout(Duration::from_secs(2), local.accept()).await.unwrap().unwrap();
        assert_eq!(limit.available_permits(), 0);
        // The Agent aborts the connection's JoinSet on a main socket disconnect.
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        let eof = tokio::time::timeout(Duration::from_secs(1), service.read(&mut byte)).await;
        assert!(matches!(eof, Ok(Ok(0))), "leaked local stream after lane cancellation: {eof:?}");
        assert_eq!(limit.available_permits(), 1);
    }
}
