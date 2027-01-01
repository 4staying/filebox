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

use filebox_protocol::link::LinkTiming;
use filebox_protocol::tunnel_pair::{self, Frame};
use filebox_protocol::{forward_quic, message::QuicOffer, tunnel_resume as resume};
use filebox_protocol::tunnel_mux::{
    self, AdaptiveCompressor, MuxKind, MUX_HEADER_LEN, MUX_INITIAL_WINDOW,
    MUX_INTERACTIVE_THRESHOLD, MUX_MAX_WINDOW,
    RST_BUSY, RST_CLOSED, RST_DISABLED, RST_FLOW_CONTROL, RST_NOT_ALLOWED, RST_PORT_NOT_TRUSTED,
    RST_REFUSED,
};

use crate::trusted_ports::TrustedPorts;

type Error = Box<dyn std::error::Error + Send + Sync>;

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const COALESCE_MAX_FRAMES: usize = 16;
const PER_STREAM_QUEUE_CAP: usize = 4;
const INTERACTIVE_BURST_LIMIT: usize = 8;

// Removing a port drops its only sender and permanently invalidates all
// outstanding leases. Re-adding the same number cannot revive a stale dial.
#[derive(Clone, Default)]
pub struct AllowedPorts(Arc<RwLock<HashMap<u16, tokio::sync::watch::Sender<()>>>>);

impl AllowedPorts {
    pub fn replace(&self, ports: HashSet<u16>) {
        let mut live = self.0.write().unwrap();
        live.retain(|port, _| ports.contains(port));
        for port in ports {
            live.entry(port).or_insert_with(|| tokio::sync::watch::channel(()).0);
        }
    }
}

impl FromIterator<u16> for AllowedPorts {
    fn from_iter<T: IntoIterator<Item = u16>>(iter: T) -> Self {
        let ports = Self::default();
        ports.replace(iter.into_iter().collect());
        ports
    }
}

/// Live forward-access policy evaluated on every multiplexed `Open`.
#[derive(Clone)]
pub struct ForwardPolicy {
    pub enabled: bool,
    pub trusted_ports: TrustedPorts,
    pub allowed_ports: AllowedPorts,
}

impl ForwardPolicy {
    fn subscribe(&self, port: u16) -> Result<tokio::sync::watch::Receiver<()>, u8> {
        if !self.enabled {
            return Err(RST_DISABLED);
        }
        if !self.trusted_ports.allows(port) {
            return Err(RST_PORT_NOT_TRUSTED);
        }
        self.allowed_ports.0.read().unwrap().get(&port)
            .map(|sender| sender.subscribe()).ok_or(RST_NOT_ALLOWED)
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
    inbound_tx: mpsc::Sender<InboundEvent>,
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
    control_tx: mpsc::Sender<Message>,
    overflow: Notify,
    fair: Mutex<FairQueueState>,
    fair_notify: Notify,
    space_notify: Notify,
}

impl LaneOutbound {
    fn new() -> (Arc<Self>, mpsc::Receiver<Message>) {
        let (control_tx, control_rx) = mpsc::channel(4096);
        let outbound = Arc::new(Self {
            control_tx, overflow: Notify::new(),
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
        // OPEN, credit and RST must never be silently discarded.
        if self.control_tx.try_send(msg).is_err() { self.overflow.notify_one(); }
    }

    /// Drop unsent data on either a local or a peer-initiated reset.
    fn discard(&self, stream_id: u32) {
        let mut state = self.fair.lock().unwrap();
        if state.queues.remove(&stream_id).is_some() {
            state.enqueued.remove(&stream_id);
            state.interactive_ring.retain(|&id| id != stream_id);
            state.bulk_ring.retain(|&id| id != stream_id);
            self.space_notify.notify_waiters();
        }
    }

    fn send_rst(&self, stream_id: u32, code: u8) {
        self.discard(stream_id);
        self.send_control(Message::Binary(tunnel_mux::encode_rst(stream_id, code).into()));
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

type DataSocket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

fn quic_dialer(
    url: &str, offers: mpsc::Receiver<QuicOffer>, quality: resume::Quality,
) -> Option<resume::Repair<forward_quic::Connection>> {
    let url = reqwest::Url::parse(url).ok()?;
    if url.scheme() != "wss" { return None; }
    let host = url.host_str()?.trim_matches(['[', ']']).to_owned();
    let offers = Arc::new(tokio::sync::Mutex::new((offers, forward_quic::Dialer::default())));
    Some(Arc::new(move |_| {
        let (offers, host, link) = (offers.clone(), host.clone(), quality.current());
        Box::pin(async move {
            let mut pending = offers.lock().await;
            let (rx, dialer) = &mut *pending;
            let offer = rx.recv().await.ok_or(())?;
            match tokio::time::timeout(link.lane_open(), dialer.dial(&host, &offer)).await {
                Ok(Ok(connection)) => Ok(connection),
                _ => {
                    tracing::debug!("Forward QUIC unavailable, keeping WSS");
                    Err(())
                }
            }
        })
    }))
}

async fn dial_lane(url: String, agent: String, ticket: String, link: LinkTiming) -> Result<DataSocket, Error> {
    let mut request = url.into_client_request()?;
    request.headers_mut().insert("x-filebox-ticket", ticket.parse()?);
    request.headers_mut().insert("x-filebox-agent", agent.parse()?);

    let config = WebSocketConfig::default()
        .max_message_size(Some(resume::MAX_MESSAGE))
        .max_frame_size(Some(resume::MAX_MESSAGE))
        .write_buffer_size(512 * 1024)
        .read_buffer_size(512 * 1024);

    let (mut socket, _) = tokio::time::timeout(
        link.lane_open(),
        connect_async_with_config(request, Some(config), true),
    )
    .await??;

    tokio::time::timeout(
        link.lane_write(),
        socket.send(Message::Binary(tunnel_mux::encode_lane_ready().into())),
    )
    .await??;

    Ok(socket)
}

pub struct Recovery {
    pub slots: [mpsc::Receiver<String>; 2],
    pub lease: tokio::sync::watch::Receiver<Option<tokio::time::Instant>>,
    pub offers: mpsc::Receiver<QuicOffer>,
}

#[allow(clippy::too_many_arguments)]
pub async fn run_lane(
    url: String,
    agent: String,
    ticket: String,
    mirror: Option<String>,
    compression: bool,
    policy: ForwardPolicy,
    admission: Arc<Semaphore>,
    bandwidth: Arc<crate::connection::SessionBandwidth>,
    link: LinkTiming,
    recovery: Option<Recovery>,
) -> Result<(), Error> {
    let quality = resume::Quality::new(link);
    let dial = |ticket| -> tunnel_pair::Dial<_, Error> {
        Box::pin(dial_lane(url.clone(), agent.clone(), ticket, link))
    };
    let (primary, secondary) = (dial(ticket), mirror.map(dial));
    let lease = recovery.as_ref().map(|r| r.lease.clone());
    let transport = if let Some(Recovery { slots, offers, .. }) = recovery {
        let quic = quic_dialer(&url, offers, quality.clone());
        let slots = slots.map(|rx| Arc::new(tokio::sync::Mutex::new(rx)));
        let dial_quality = quality.clone();
        let repair: resume::Repair<_> = Arc::new(move |slot| {
            let link = dial_quality.current();
            let (url, agent, rx) = (url.clone(), agent.clone(), slots[slot].clone());
            Box::pin(async move {
                let ticket = rx.lock().await.recv().await.ok_or(())?;
                let result = dial_lane(url, agent, ticket, link).await;
                tracing::debug!(slot, connected = result.is_ok(), "Forward path repair");
                result.map_err(|_| ())
            })
        });
        let codec = resume::Codec {
            data: |m| if let Message::Binary(b) = m { Some(b.as_ref()) } else { None },
            binary: |b| Message::Binary(b.into()),
            heartbeat: || Message::Pong(Bytes::new()),
            closed: |m| matches!(m, Message::Close(_) | Message::Text(_)),
        };
        let socket = resume::connect(primary, secondary, quic, link.lane_open()).await?;
        resume::split(socket, true, repair, codec, quality.clone(), None)
    } else {
        tunnel_pair::connect(primary, secondary).await?.split(link, |msg| match msg {
            Message::Binary(_) => Frame::Binary,
            Message::Ping(_) | Message::Pong(_) => Frame::Control,
            _ => Frame::Close,
        })
    };
    serve_mux(transport, compression, policy, admission, bandwidth, quality, lease, |port| async move {
        let tcp = crate::tunnel::dial(port).await?;
        let _ = tcp.set_nodelay(true);
        Ok(tcp.into_split())
    }).await
}

// Keep dial and transport construction outside the mux. Production always
// uses the loopback-only dial above. Tests supply bounded in-memory pipes.
#[allow(clippy::too_many_arguments)]
async fn serve_mux<D, F, R, W>(
    (mut sink, mut source, driver): resume::Transport<Message>,
    compression: bool,
    policy: ForwardPolicy,
    admission: Arc<Semaphore>,
    bandwidth: Arc<crate::connection::SessionBandwidth>,
    quality: resume::Quality,
    lease: Option<tokio::sync::watch::Receiver<Option<tokio::time::Instant>>>,
    dial: D,
) -> Result<(), Error>
where
    D: Fn(u16) -> F,
    F: std::future::Future<Output = std::io::Result<(R, W)>> + Send + 'static,
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let link = quality.current();
    let write_timeout = if lease.is_some() { resume::RECOVERY } else { link.lane_write() };
    let idle_timeout = if lease.is_some() { resume::RECOVERY + link.lane_idle() } else { link.lane_idle() };
    let (outbound, mut control_rx) = LaneOutbound::new();
    let streams: Arc<Mutex<HashMap<u32, StreamHandle>>> = Arc::new(Mutex::new(HashMap::new()));

    // Writer loop: drains control first, then fair-scheduled data frames, coalescing
    // immediately-available frames into a single `flush()` with zero artificial delay.
    let writer_quality = quality.clone();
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

            // feed can block on a full write buffer before flush is reached.
            tokio::time::timeout(write_timeout, async {
                let (first_msg, mut batch_bytes) = first;
                let mut batch_frames = 1usize;
                sink.feed(first_msg).await?;

                while batch_frames < COALESCE_MAX_FRAMES && batch_bytes < writer_quality.chunk_bytes() * 4 {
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
                sink.flush().await
            }).await??;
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
            let frame = tokio::time::timeout(idle_timeout, source.next()).await?;
            match frame {
                Some(Ok(Message::Binary(raw))) => {
                    let (header, payload) = tunnel_mux::decode_header(&raw, compression)?;
                    match header.kind {
                        MuxKind::Open => {
                            while workers.try_join_next().is_some() {}
                            let port = tunnel_mux::decode_open_port(payload)?;
                            if lease.as_ref().is_some_and(|l| l.borrow().is_some()) {
                                reader_outbound.send_rst(header.stream_id, RST_BUSY);
                                continue;
                            }
                            let access = match policy.subscribe(port) {
                                Ok(access) => access,
                                Err(code) => {
                                    reader_outbound.send_rst(header.stream_id, code);
                                    continue;
                                }
                            };
                            let Ok(permit) = admission.clone().try_acquire_owned() else {
                                reader_outbound.send_rst(header.stream_id, RST_BUSY);
                                continue;
                            };
                            let (inbound_tx, inbound_rx) = mpsc::channel(4096 + 2); // Reserve FIN and RST slots.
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
                                    reader_outbound.clone(), reader_streams.clone(), permit, quality.clone(),
                                    access, dial(port),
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
                                    if prev.is_err() || handle.inbound_tx.capacity() <= 2 {
                                        handle.cancelled.store(true, Ordering::Release);
                                        handle.worker.abort();
                                        true
                                    } else {
                                        let _ = handle.inbound_tx.try_send(InboundEvent::Data {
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
                                let _ = handle.inbound_tx.try_send(InboundEvent::Fin);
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
                            let mut map = reader_streams.lock().unwrap();
                            if let Some(handle) = map.get(&header.stream_id) {
                                if tunnel_mux::grant_credit(&handle.send_window, inc) {
                                    handle.send_window_notify.notify_waiters();
                                } else {
                                    handle.cancelled.store(true, Ordering::Release);
                                    handle.worker.abort();
                                    map.remove(&header.stream_id);
                                    drop(map);
                                    reader_outbound.send_rst(header.stream_id, RST_FLOW_CONTROL);
                                }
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
        _ = outbound.overflow.notified() => Err("Mux control queue saturated".into()),
        _ = driver => Err("Mux transport closed".into()),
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
async fn run_stream<R, W>(
    stream_id: u32,
    port: u16,
    compression: bool,
    mut inbound_rx: mpsc::Receiver<InboundEvent>,
    send_window: Arc<AtomicUsize>,
    send_window_notify: Arc<Notify>,
    recv_budget: Arc<AtomicUsize>,
    cancelled: Arc<AtomicBool>,
    outbound: Arc<LaneOutbound>,
    streams: Arc<Mutex<HashMap<u32, StreamHandle>>>,
    _permit: OwnedSemaphorePermit,
    quality: resume::Quality,
    mut access: tokio::sync::watch::Receiver<()>,
    dial: impl std::future::Future<Output = std::io::Result<(R, W)>>,
) where
    R: tokio::io::AsyncRead + Unpin,
    W: tokio::io::AsyncWrite + Unpin,
{
    // This deadline belongs to the local service. A long WAN recovery
    // budget should not pin an admission permit on a stuck local accept.
    let dial_timeout = Duration::from_secs(if quality.current() == LinkTiming::Normal { 5 } else { 15 });
    let connected = tokio::select! {
        biased;
        _ = access.changed() => {
            streams.lock().unwrap().remove(&stream_id);
            outbound.send_rst(stream_id, RST_NOT_ALLOWED);
            return;
        }
        result = tokio::time::timeout(dial_timeout, dial) => result,
    };
    let (mut tcp_read, mut tcp_write) = match connected.map_err(std::io::Error::from).and_then(|r| r) {
        Ok(stream) => stream,
        Err(error) => {
            tracing::debug!(port, ?error, "Forward loopback connection failed");
            streams.lock().unwrap().remove(&stream_id);
            outbound.send_rst(stream_id, RST_REFUSED);
            return;
        }
    };

    let tx_outbound = outbound.clone();
    let tx_cancelled = cancelled.clone();
    let tx_window_notify = send_window_notify.clone();
    let to_hub = async move {
        let mut buf = vec![0u8; tunnel_mux::MUX_MAX_DATA_CHUNK];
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
                    break avail.min(quality.chunk_bytes());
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

    let reset = tokio::select! {
        biased;
        _ = access.changed() => Some(RST_NOT_ALLOWED),
        result = async { tokio::try_join!(to_hub, to_local) } => result.err().map(|_| RST_CLOSED),
    };
    let was_cancelled = cancelled.swap(true, Ordering::AcqRel);
    send_window_notify.notify_waiters();
    streams.lock().unwrap().remove(&stream_id);
    if let Some(code) = reset.filter(|_| !was_cancelled) {
        outbound.send_rst(stream_id, code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn paired_lane_keeps_the_same_local_tcp_session_after_a_path_dies() {
        tokio::time::timeout(Duration::from_secs(10), async {
            let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let local = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = local.local_addr().unwrap().port();
            let policy = ForwardPolicy {
                enabled: true, trusted_ports: TrustedPorts::Ranges(vec![(port, port)]),
                allowed_ports: [port].into_iter().collect(),
            };
            let limit = Arc::new(Semaphore::new(2));
            let task = tokio::spawn(run_lane(
                format!("ws://{}/ws/agent-data", hub.local_addr().unwrap()),
                "agent".into(), "one".into(), Some("two".into()), true, policy, limit.clone(),
                Arc::new(crate::connection::SessionBandwidth::new()), LinkTiming::Slow, None,
            ));
            let mut a = tokio_tungstenite::accept_async(hub.accept().await.unwrap().0).await.unwrap();
            assert!(matches!(a.next().await, Some(Ok(Message::Binary(_)))));
            // First path is usable before the other handshake completes.
            let open = Message::Binary(tunnel_mux::encode_open(1, port).into());
            a.send(open.clone()).await.unwrap();
            let (mut service, _) = local.accept().await.unwrap();
            service.write_all(b"early").await.unwrap();
            let first = a.next().await.unwrap().unwrap();
            let mut b = tokio_tungstenite::accept_async(hub.accept().await.unwrap().0).await.unwrap();
            assert!(matches!(b.next().await, Some(Ok(Message::Binary(_)))));
            assert_eq!(b.next().await.unwrap().unwrap(), first);
            let mut encoder = AdaptiveCompressor::new(true);
            let data = Message::Binary(encoder.encode_data(1, b"same").unwrap().into());
            a.send(data.clone()).await.unwrap();
            let mut bytes = [0; 4];
            service.read_exact(&mut bytes).await.unwrap();
            assert_eq!(&bytes, b"same");
            drop(a);
            // A late duplicate Open and two identical *distinct* messages.
            b.send(open).await.unwrap();
            b.send(data.clone()).await.unwrap();
            b.send(data).await.unwrap();
            b.send(Message::Binary(tunnel_mux::encode_fin(1).into())).await.unwrap();
            let mut tail = Vec::new();
            service.read_to_end(&mut tail).await.unwrap();
            assert_eq!(tail, b"same");
            assert_eq!(limit.available_permits(), 1);
            service.write_all(b"after").await.unwrap();
            let msg = b.next().await.unwrap().unwrap().into_data();
            assert_eq!(tunnel_mux::decode_header(&msg, true).unwrap().1, b"after");
            drop(b);
            assert!(task.await.unwrap().is_err());
            assert_eq!(limit.available_permits(), 2);
        }).await.expect("pair stopped making progress");
    }

    #[tokio::test]
    async fn aborting_lane_releases_silent_loopback_stream_and_permit() {
        let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = local.local_addr().unwrap().port();
        let policy = ForwardPolicy {
            enabled: true,
            trusted_ports: TrustedPorts::Ranges(vec![(port, port)]),
            allowed_ports: [port].into_iter().collect(),
        };
        let limit = Arc::new(Semaphore::new(1));
        let task = tokio::spawn(run_lane(
            format!("ws://{}/ws/agent-data", hub.local_addr().unwrap()),
            "agent".into(), "ticket".into(), None, true, policy, limit.clone(),
            Arc::new(crate::connection::SessionBandwidth::new()), LinkTiming::Normal, None,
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

#[cfg(test)]
#[path = "tunnel_resume_tests.rs"]
mod resume_tests;
