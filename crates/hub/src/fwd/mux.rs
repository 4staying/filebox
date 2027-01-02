//! Hub-side multiplexed web forwarding over replaceable QUIC and WSS paths.
//!
//! Architecture:
//! - Each online agent generation owns a `MuxPool` of up to `MAX_MUX_LANES` (default 4)
//!   persistent `/ws/agent-data` WebSocket lanes.
//! - Opening a stream (`open_stream`) picks the least-loaded alive lane and sends
//!   `MuxKind::Open` immediately (0-RTT: Hyper's HTTP request bytes follow right behind
//!   and coalesce into the same TCP/TLS write via `feed` + `flush`).
//! - Dynamic lane scaling opens additional lanes in the background as concurrency rises,
//!   eliminating both TCP slow-start storms (at most 4 sockets vs 256) and single-TCP
//!   head-of-line blocking on lossy links.
//! - `MuxStream` implements `AsyncRead + AsyncWrite` directly over per-stream channels
//!   without intermediate `DuplexStream` ring buffers or per-connection bridge tasks.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use axum::http::StatusCode;
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncWrite, DuplexStream, ReadBuf};
use tokio::sync::{mpsc, oneshot, Notify, OwnedSemaphorePermit};
use tokio_util::sync::CancellationToken;

use filebox_protocol::message::HubMessage;
use filebox_protocol::link::LinkTiming;
use filebox_protocol::tunnel_pair::{self, Frame};
use filebox_protocol::tunnel_resume as resume;
use filebox_protocol::tunnel_mux::{
    self, AdaptiveCompressor, MuxKind, MUX_HEADER_LEN, MUX_INITIAL_WINDOW,
    MUX_INTERACTIVE_THRESHOLD, MUX_MAX_WINDOW, RST_CLOSED, RST_FLOW_CONTROL,
    RST_PORT_NOT_TRUSTED,
};

use crate::agent_registry::AgentStatus;
use crate::state::AppState;

const DEFAULT_MAX_MUX_LANES: usize = 4;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const COALESCE_MAX_FRAMES: usize = 16;
const PER_STREAM_QUEUE_CAP: usize = 4;
const INTERACTIVE_BURST_LIMIT: usize = 8;

pub const RST_NONE: u8 = 0xff;
pub const RST_LANE_CLOSED: u8 = 0xfe;

fn max_mux_lanes() -> usize {
    static MAX: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *MAX.get_or_init(|| {
        std::env::var("FILEBOX_TUNNEL_MUX_LANES")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .map(|n| n.clamp(1, 8))
            .unwrap_or(DEFAULT_MAX_MUX_LANES)
    })
}

/// Reserve physical sockets within the configured cap. Never place a
/// background transfer on the pair used by a live WebSocket or event stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Group {
    Shared,
    Ordinary(usize),
    Stream,
    Pair,
}

impl Group {
    pub(super) fn select(link: LinkTiming, supported: bool, streaming: bool) -> Self {
        Self::plan(link, supported, streaming, max_mux_lanes())
    }

    fn plan(link: LinkTiming, supported: bool, streaming: bool, cap: usize) -> Self {
        if (link == LinkTiming::Normal && !supported) || cap < 2 { return Self::Shared; }
        let pair = supported && cap >= 3;
        if !streaming { return Self::Ordinary(cap - if pair { 2 } else { 1 }); }
        if pair { Self::Pair } else { Self::Stream }
    }

    fn limit(self) -> usize {
        match self {
            Self::Shared => max_mux_lanes(),
            Self::Ordinary(n) => n,
            Self::Stream | Self::Pair => 1,
        }
    }
}

pub(crate) struct MuxTicket {
    pub agent: String,
    pub generation: u64,
    pub expires: Instant,
    pub tx: oneshot::Sender<Result<WebSocket, StatusCode>>,
}

struct MuxTicketCleanup {
    store: Arc<super::TunnelStore>,
    ticket: String,
}

impl Drop for MuxTicketCleanup {
    fn drop(&mut self) {
        self.store.mux_tickets.lock().unwrap().remove(&self.ticket);
    }
}

/// Unified stream abstraction used by `fwd::pool` so both multiplexed and legacy
/// agents share the exact same Hyper HTTP/1.1 client and WebSocket upgrade code.
pub(super) enum TunnelIo {
    Mux(MuxStream),
    Legacy(DuplexStream),
}

impl AsyncRead for TunnelIo {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Mux(s) => Pin::new(s).poll_read(cx, buf),
            Self::Legacy(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for TunnelIo {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            Self::Mux(s) => Pin::new(s).poll_write(cx, buf),
            Self::Legacy(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Mux(s) => Pin::new(s).poll_flush(cx),
            Self::Legacy(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Mux(s) => Pin::new(s).poll_shutdown(cx),
            Self::Legacy(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

enum InboundEvent {
    Data { compressed: bool, raw_frame: Bytes },
    Fin,
    Rst(u8),
}

struct StreamEntry {
    inbound_tx: mpsc::Sender<InboundEvent>,
    send_window: Arc<AtomicUsize>,
    write_waker: Arc<Mutex<Option<Waker>>>,
    recv_budget: Arc<AtomicUsize>,
    cancelled: Arc<AtomicBool>,
    reset_code: Arc<AtomicU8>,
}

struct OutboundItem {
    message: Message,
    payload_len: usize,
    interactive: bool,
}

struct FairQueueState {
    queues: HashMap<u32, VecDeque<OutboundItem>>,
    write_wakers: HashMap<u32, Waker>,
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
}

impl LaneOutbound {
    fn new() -> (Arc<Self>, mpsc::Receiver<Message>) {
        let (control_tx, control_rx) = mpsc::channel(4096);
        let outbound = Arc::new(Self {
            control_tx, overflow: Notify::new(),
            fair: Mutex::new(FairQueueState {
                queues: HashMap::new(),
                write_wakers: HashMap::new(),
                interactive_ring: VecDeque::new(),
                bulk_ring: VecDeque::new(),
                enqueued: HashSet::new(),
                interactive_streak: 0,
                closed: false,
            }),
            fair_notify: Notify::new(),
        });
        (outbound, control_rx)
    }

    fn send_control(&self, msg: Message) {
        // OPEN, credit and RST must never be silently discarded.
        if self.control_tx.try_send(msg).is_err() { self.overflow.notify_one(); }
    }

    fn discard(&self, stream_id: u32) {
        let waker = {
            let mut state = self.fair.lock().unwrap();
            if state.queues.remove(&stream_id).is_some() {
                state.enqueued.remove(&stream_id);
                state.interactive_ring.retain(|&id| id != stream_id);
                state.bulk_ring.retain(|&id| id != stream_id);
            }
            state.write_wakers.remove(&stream_id)
        };
        if let Some(w) = waker {
            w.wake();
        }
    }

    fn send_rst(&self, stream_id: u32, code: u8) {
        self.discard(stream_id);
        self.send_control(Message::Binary(tunnel_mux::encode_rst(stream_id, code).into()));
    }

    fn close(&self) {
        let wakers: Vec<Waker> = {
            let mut state = self.fair.lock().unwrap();
            state.closed = true;
            state.queues.clear();
            state.interactive_ring.clear();
            state.bulk_ring.clear();
            state.enqueued.clear();
            state.write_wakers.drain().map(|(_, w)| w).collect()
        };
        for w in wakers {
            w.wake();
        }
        self.fair_notify.notify_waiters();
    }

    fn has_capacity_or_register(&self, stream_id: u32, waker: &Waker) -> Result<bool, ()> {
        let mut state = self.fair.lock().unwrap();
        if state.closed {
            return Err(());
        }
        let len = state.queues.get(&stream_id).map_or(0, VecDeque::len);
        if len < PER_STREAM_QUEUE_CAP {
            Ok(true)
        } else {
            state.write_wakers.insert(stream_id, waker.clone());
            Ok(false)
        }
    }

    fn push_stream_item(
        &self,
        stream_id: u32,
        message: Message,
        payload_len: usize,
        interactive: bool,
    ) -> bool {
        let mut state = self.fair.lock().unwrap();
        if state.closed {
            return false;
        }
        let is_interactive = {
            let q = state.queues.entry(stream_id).or_default();
            q.push_back(OutboundItem {
                message,
                payload_len,
                interactive,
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
        true
    }

    fn enqueue_fin(&self, stream_id: u32) {
        let _ = self.push_stream_item(
            stream_id,
            Message::Binary(tunnel_mux::encode_fin(stream_id).into()),
            0,
            true,
        );
    }

    fn try_pop_data(&self) -> Option<(Message, usize)> {
        let (result, wake) = {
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
                let wake = state.write_wakers.remove(&stream_id);
                break ((item.message, item.payload_len.max(16)), wake);
            }
        };
        if let Some(w) = wake {
            w.wake();
        }
        Some(result)
    }
}

pub(crate) struct MuxLane {
    paths: Arc<resume::Paths>,
    quality: resume::Quality,
    streaming: AtomicUsize,
    degraded: Arc<AtomicBool>,
    alive: AtomicBool,
    next_stream_id: AtomicU32,
    active_streams: AtomicUsize,
    outbound: Arc<LaneOutbound>,
    streams: Arc<Mutex<HashMap<u32, StreamEntry>>>,
    cancel: CancellationToken,
}

impl MuxLane {
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire) && !self.cancel.is_cancelled()
    }

    fn accepts_open(&self) -> bool {
        self.is_alive() && self.paths.available() && self.next_stream_id.load(Ordering::Acquire) != u32::MAX
    }

    fn reusable(&self) -> bool {
        if !self.is_alive() { return false; }
        // A partial dial can still serve its first request. After a path
        // failure keep live sessions intact, then renew both single-use
        // tickets on the next request once the lane has drained.
        // Stream IDs double as replay identities. Drain the lane rather
        // than wrapping into a still-live or previously retired ID.
        let next = self.next_stream_id.load(Ordering::Acquire);
        if next == u32::MAX || (self.degraded.load(Ordering::Acquire) && next > 1) {
            let streams = self.streams.lock().unwrap();
            if streams.is_empty() && self.active_count() == 0 {
                self.cancel.cancel();
                return false;
            }
        }
        true
    }

    fn active_count(&self) -> usize {
        self.active_streams.load(Ordering::Relaxed)
    }

    async fn spawn(primary: tunnel_pair::Dial<WebSocket, StatusCode>,
        secondary: Option<tunnel_pair::Dial<WebSocket, StatusCode>>, cancel: CancellationToken, link: LinkTiming,
        repair: Option<resume::Repair<WebSocket>>, paths: Arc<resume::Paths>,
        quic: Option<resume::Repair<filebox_protocol::forward_quic::Connection>>) -> Result<Arc<Self>, StatusCode> {
        let quality = resume::Quality::new(link);
        let resumable = repair.is_some();
        let degraded;
        let transport = if let Some(repair) = repair {
            let codec = resume::Codec {
                data: |m| if let Message::Binary(b) = m { Some(b.as_ref()) } else { None },
                binary: |b| Message::Binary(b.into()),
                heartbeat: || Message::Pong(Bytes::new()),
                closed: |m| matches!(m, Message::Close(_) | Message::Text(_)),
            };
            degraded = Arc::new(AtomicBool::new(false));
            let socket = resume::connect(primary, secondary, quic, link.lane_open()).await?;
            resume::split(socket, false, repair, codec, quality.clone(), Some(paths.clone()))
        } else {
            let socket = tunnel_pair::connect(primary, secondary).await?;
            degraded = socket.degraded.clone();
            socket.split(link, |msg| match msg {
                Message::Binary(_) => Frame::Binary,
                Message::Ping(_) | Message::Pong(_) => Frame::Control,
                _ => Frame::Close,
            })
        };
        Ok(Self::serve(transport, cancel, quality, degraded, resumable, paths))
    }

    fn serve(
        (mut sink, mut source, driver): resume::Transport<Message>,
        cancel: CancellationToken,
        quality: resume::Quality,
        degraded: Arc<AtomicBool>,
        resumable: bool,
        paths: Arc<resume::Paths>,
    ) -> Arc<Self> {
        let link = quality.current();
        let write_timeout = if resumable { resume::RECOVERY } else { link.lane_write() };
        let idle_timeout = if resumable { resume::RECOVERY + link.lane_idle() } else { link.lane_idle() };
        let (outbound, mut control_rx) = LaneOutbound::new();
        let lane = Arc::new(Self {
            paths, quality: quality.clone(), streaming: AtomicUsize::new(0), degraded,
            alive: AtomicBool::new(true),
            next_stream_id: AtomicU32::new(1),
            active_streams: AtomicUsize::new(0),
            outbound: outbound.clone(),
            streams: Arc::new(Mutex::new(HashMap::new())),
            cancel,
        });

        let lane_driver = lane.clone();
        tokio::spawn(async move {
            let writer_outbound = lane_driver.outbound.clone();
            let writer = async move {
                let mut heartbeat = tokio::time::interval(HEARTBEAT_INTERVAL);
                heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                heartbeat.tick().await;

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
                                    None => return Ok::<_, io::Error>(()),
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
                        sink.feed(first_msg).await.map_err(io::Error::other)?;

                        while batch_frames < COALESCE_MAX_FRAMES && batch_bytes < quality.chunk_bytes() * 4 {
                            if let Ok(msg) = control_rx.try_recv() {
                                batch_bytes += 32;
                                batch_frames += 1;
                                sink.feed(msg).await.map_err(io::Error::other)?;
                            } else if let Some((msg, size)) = writer_outbound.try_pop_data() {
                                batch_bytes += size;
                                batch_frames += 1;
                                sink.feed(msg).await.map_err(io::Error::other)?;
                            } else {
                                break;
                            }
                        }

                        sink.flush().await.map_err(io::Error::other)
                    }).await.map_err(io::Error::other)??;
                }
            };

            let reader_outbound = lane_driver.outbound.clone();
            let reader_streams = lane_driver.streams.clone();
            let reader = async move {
                loop {
                    let frame = tokio::time::timeout(idle_timeout, source.next())
                        .await
                        .map_err(io::Error::other)?;
                    match frame {
                        Some(Ok(Message::Binary(raw))) => {
                            let (header, payload) =
                                tunnel_mux::decode_header(&raw, true).map_err(io::Error::other)?;
                            match header.kind {
                                MuxKind::Data => {
                                    let len = payload.len();
                                    if len == 0 {
                                        continue;
                                    }
                                    let flow_violation = {
                                        let map = reader_streams.lock().unwrap();
                                        if let Some(entry) = map.get(&header.stream_id) {
                                            let prev = entry.recv_budget.fetch_update(
                                                Ordering::AcqRel,
                                                Ordering::Acquire,
                                                |cur| cur.checked_sub(len),
                                            );
                                            if prev.is_err() || entry.inbound_tx.capacity() <= 2 {
                                                entry.cancelled.store(true, Ordering::Release);
                                                entry.reset_code.store(RST_FLOW_CONTROL, Ordering::Release);
                                                let _ = entry.inbound_tx.try_send(InboundEvent::Rst(RST_FLOW_CONTROL));
                                                if let Some(w) = entry.write_waker.lock().unwrap().take() {
                                                    w.wake();
                                                }
                                                true
                                            } else {
                                                let _ = entry.inbound_tx.try_send(InboundEvent::Data {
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
                                    if let Some(entry) = map.get(&header.stream_id) {
                                        let _ = entry.inbound_tx.try_send(InboundEvent::Fin);
                                    }
                                }
                                MuxKind::Rst => {
                                    let code = tunnel_mux::decode_rst_code(payload)
                                        .map_err(io::Error::other)?;
                                    if let Some(entry) =
                                        reader_streams.lock().unwrap().remove(&header.stream_id)
                                    {
                                        entry.cancelled.store(true, Ordering::Release);
                                        entry.reset_code.store(code, Ordering::Release);
                                        reader_outbound.discard(header.stream_id);
                                        let _ = entry.inbound_tx.try_send(InboundEvent::Rst(code));
                                        if let Some(w) = entry.write_waker.lock().unwrap().take() {
                                            w.wake();
                                        }
                                    }
                                }
                                MuxKind::WindowUpdate => {
                                    let inc = tunnel_mux::decode_window_increment(payload)
                                        .map_err(io::Error::other)?;
                                    let (wake, valid) = {
                                        let mut map = reader_streams.lock().unwrap();
                                        let Some(entry) = map.get(&header.stream_id) else { continue; };
                                        let valid = tunnel_mux::grant_credit(&entry.send_window, inc);
                                        if !valid {
                                            entry.cancelled.store(true, Ordering::Release);
                                            entry.reset_code.store(RST_FLOW_CONTROL, Ordering::Release);
                                            let _ = entry.inbound_tx.try_send(InboundEvent::Rst(RST_FLOW_CONTROL));
                                        }
                                        let wake = entry.write_waker.lock().unwrap().take();
                                        if !valid { map.remove(&header.stream_id); }
                                        (wake, valid)
                                    };
                                    if !valid { reader_outbound.send_rst(header.stream_id, RST_FLOW_CONTROL); }
                                    if let Some(w) = wake { w.wake(); }
                                }
                                MuxKind::Open | MuxKind::LaneReady => {
                                    return Err::<(), io::Error>(io::Error::other("Unexpected mux frame from agent"));
                                }
                            }
                        }
                        Some(Ok(Message::Ping(data))) => {
                            reader_outbound.send_control(Message::Pong(data));
                        }
                        Some(Ok(Message::Pong(_))) => {}
                        _ => return Err(io::Error::other("Mux lane closed")),
                    }
                }
            };

            let lane_cancel = lane_driver.cancel.clone();
            tokio::select! {
                _ = lane_cancel.cancelled() => {}
                _ = lane_driver.outbound.overflow.notified() => tracing::warn!("Mux control queue saturated"),
                _ = driver => tracing::warn!(streams = lane_driver.active_count(), "Forward ACK progress deadline expired"),
                result = writer => tracing::debug!(?result, ?link, "Forward lane writer ended"),
                result = reader => tracing::debug!(?result, ?link, "Forward lane reader ended"),
            }

            // Tear down lane and wake every stream attached to it.
            lane_driver.alive.store(false, Ordering::Release);
            lane_driver.paths.wake_waiters();
            lane_driver.outbound.close();
            let remaining: Vec<StreamEntry> = lane_driver
                .streams
                .lock()
                .unwrap()
                .drain()
                .map(|(_, e)| e)
                .collect();
            for entry in remaining {
                entry.cancelled.store(true, Ordering::Release);
                let _ = entry.reset_code.compare_exchange(
                    RST_NONE,
                    RST_LANE_CLOSED,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                );
                if let Some(w) = entry.write_waker.lock().unwrap().take() {
                    w.wake();
                }
            }
        });

        lane
    }

    fn open_stream(
        self: &Arc<Self>,
        port: u16,
        cancel: CancellationToken,
        permit: OwnedSemaphorePermit,
    ) -> Result<MuxStream, OwnedSemaphorePermit> {
        if !self.accepts_open() || cancel.is_cancelled() {
            return Err(permit);
        }
        let stream_id;

        let (inbound_tx, inbound_rx) = mpsc::channel(4096 + 2); // Reserve FIN and RST slots.
        let send_window = Arc::new(AtomicUsize::new(MUX_INITIAL_WINDOW as usize));
        let write_waker = Arc::new(Mutex::new(None));
        let recv_budget = Arc::new(AtomicUsize::new(MUX_INITIAL_WINDOW as usize));
        let cancelled = Arc::new(AtomicBool::new(false));
        let reset_code = Arc::new(AtomicU8::new(RST_NONE));

        {
            let mut map = self.streams.lock().unwrap();
            if !self.accepts_open() || cancel.is_cancelled() {
                return Err(permit);
            }
            // Allocation and registration share the same critical section.
            // Failed admission must not leave holes in retired ID ranges.
            stream_id = self.next_stream_id.fetch_add(1, Ordering::AcqRel);
            self.active_streams.fetch_add(1, Ordering::Relaxed);
            map.insert(
                stream_id,
                StreamEntry {
                    inbound_tx,
                    send_window: send_window.clone(),
                    write_waker: write_waker.clone(),
                    recv_budget: recv_budget.clone(),
                    cancelled: cancelled.clone(),
                    reset_code: reset_code.clone(),
                },
            );
        }

        // OPEN belongs in the same FIFO as the first application bytes.
        // A concurrent writer may have checked the control queue just before
        // this call and could otherwise dequeue DATA ahead of OPEN.
        self.outbound.push_stream_item(stream_id,
            Message::Binary(tunnel_mux::encode_open(stream_id, port).into()), 0, true);

        Ok(MuxStream {
            lane: self.clone(),
            stream_id,
            inbound_rx,
            read_buf: Bytes::new(),
            read_eof: false,
            write_fin_sent: false,
            target_window: MUX_INITIAL_WINDOW as usize,
            consumed_since_update: 0,
            window_started: Instant::now(),
            recv_budget,
            send_window,
            write_waker,
            compressor: AdaptiveCompressor::new(true),
            cancelled,
            reset_code,
            received_any_data: Arc::new(AtomicBool::new(false)),
            cancel,
            _permit: permit,
            ordinary_permit: None,
            application_permit: None,
        })
    }
}

pub(super) struct MuxStream {
    lane: Arc<MuxLane>,
    stream_id: u32,
    inbound_rx: mpsc::Receiver<InboundEvent>,
    read_buf: Bytes,
    read_eof: bool,
    write_fin_sent: bool,
    target_window: usize,
    consumed_since_update: usize,
    window_started: Instant,
    recv_budget: Arc<AtomicUsize>,
    send_window: Arc<AtomicUsize>,
    write_waker: Arc<Mutex<Option<Waker>>>,
    compressor: AdaptiveCompressor,
    cancelled: Arc<AtomicBool>,
    pub(super) reset_code: Arc<AtomicU8>,
    pub(super) received_any_data: Arc<AtomicBool>,
    cancel: CancellationToken,
    _permit: OwnedSemaphorePermit,
    pub(super) ordinary_permit: Option<OwnedSemaphorePermit>,
    pub(super) application_permit: Option<OwnedSemaphorePermit>,
}

impl Drop for MuxStream {
    fn drop(&mut self) {
        self.lane.streams.lock().unwrap().remove(&self.stream_id);
        if self.lane.active_streams.fetch_sub(1, Ordering::AcqRel) == 1
            && self.lane.next_stream_id.load(Ordering::Acquire) == u32::MAX {
            self.lane.paths.wake_waiters();
        }
        let peer_reset = self.cancelled.swap(true, Ordering::AcqRel);
        if !peer_reset && (!self.write_fin_sent || !self.read_eof) && self.lane.is_alive() {
            self.lane.outbound.send_rst(self.stream_id, RST_CLOSED);
        }
    }
}

impl AsyncRead for MuxStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.cancel.is_cancelled() {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "Tunnel cancelled",
            )));
        }
        if !this.read_buf.is_empty() {
            let n = this.read_buf.len().min(buf.remaining());
            buf.put_slice(&this.read_buf[..n]);
            let _ = this.read_buf.split_to(n);
            return Poll::Ready(Ok(()));
        }
        if this.read_eof {
            return Poll::Ready(Ok(()));
        }

        loop {
            match this.inbound_rx.poll_recv(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(None) => {
                    let _ = this.reset_code.compare_exchange(
                        RST_NONE,
                        RST_LANE_CLOSED,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    );
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "Mux lane closed",
                    )));
                }
                Poll::Ready(Some(InboundEvent::Fin)) => {
                    this.read_eof = true;
                    return Poll::Ready(Ok(()));
                }
                Poll::Ready(Some(InboundEvent::Rst(code))) => {
                    this.reset_code.store(code, Ordering::Release);
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::ConnectionReset,
                        format!("Mux stream reset ({code})"),
                    )));
                }
                Poll::Ready(Some(InboundEvent::Data {
                    compressed,
                    raw_frame,
                })) => {
                    this.received_any_data.store(true, Ordering::Release);
                    let wire_len = raw_frame.len().saturating_sub(MUX_HEADER_LEN);
                    this.consumed_since_update += wire_len;
                    let link = this.lane.quality.current();
                    if this.consumed_since_update >= this.target_window / link.window_update_divisor() {
                        let mut increment = this.consumed_since_update;
                        if this.window_started.elapsed() < link.window_grow_interval()
                            && this.target_window < MUX_MAX_WINDOW as usize
                        {
                            let next_window = (this.target_window * 2).min(MUX_MAX_WINDOW as usize);
                            increment += next_window - this.target_window;
                            this.target_window = next_window;
                        }
                        this.recv_budget.fetch_add(increment, Ordering::AcqRel);
                        this.lane.outbound.send_control(Message::Binary(
                            tunnel_mux::encode_window_update(this.stream_id, increment as u32)
                                .into(),
                        ));
                        this.consumed_since_update = 0;
                        this.window_started = Instant::now();
                    }

                    let decoded = if compressed {
                        match tunnel_mux::decompress_data(&raw_frame[MUX_HEADER_LEN..]) {
                            Ok(bytes) => Bytes::from(bytes),
                            Err(err) => {
                                this.lane
                                    .outbound
                                    .send_rst(this.stream_id, RST_CLOSED);
                                return Poll::Ready(Err(io::Error::other(err)));
                            }
                        }
                    } else {
                        raw_frame.slice(MUX_HEADER_LEN..)
                    };

                    if decoded.is_empty() {
                        continue;
                    }
                    let n = decoded.len().min(buf.remaining());
                    buf.put_slice(&decoded[..n]);
                    if n < decoded.len() {
                        this.read_buf = decoded.slice(n..);
                    }
                    return Poll::Ready(Ok(()));
                }
            }
        }
    }
}

impl AsyncWrite for MuxStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        if this.cancel.is_cancelled()
            || this.cancelled.load(Ordering::Acquire)
            || !this.lane.is_alive()
        {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "Mux stream closed",
            )));
        }
        if buf.is_empty() {
            return Poll::Ready(Ok(0));
        }

        let mut avail = this.send_window.load(Ordering::Acquire);
        if avail == 0 {
            *this.write_waker.lock().unwrap() = Some(cx.waker().clone());
            avail = this.send_window.load(Ordering::Acquire);
            if avail == 0 {
                if this.cancelled.load(Ordering::Acquire) || !this.lane.is_alive() {
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "Mux stream closed",
                    )));
                }
                return Poll::Pending;
            }
        }

        match this
            .lane
            .outbound
            .has_capacity_or_register(this.stream_id, cx.waker())
        {
            Ok(true) => {}
            Ok(false) => return Poll::Pending,
            Err(()) => {
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "Mux lane closed",
                )));
            }
        }

        let chunk_len = buf.len().min(this.lane.quality.chunk_bytes()).min(avail);
        let frame = this
            .compressor
            .encode_data(this.stream_id, &buf[..chunk_len])
            .map_err(io::Error::other)?;
        let wire_len = frame.len() - MUX_HEADER_LEN;
        this.send_window.fetch_sub(wire_len, Ordering::AcqRel);
        let interactive = chunk_len <= MUX_INTERACTIVE_THRESHOLD;
        if !this.lane.outbound.push_stream_item(
            this.stream_id,
            Message::Binary(frame.into()),
            wire_len,
            interactive,
        ) {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "Mux lane closed",
            )));
        }
        Poll::Ready(Ok(chunk_len))
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if !this.write_fin_sent {
            this.write_fin_sent = true;
            if this.lane.is_alive() && !this.cancelled.load(Ordering::Acquire) {
                this.lane.outbound.enqueue_fin(this.stream_id);
            }
        }
        Poll::Ready(Ok(()))
    }
}

// Reuse a warm HTTP stream unless it shares a busy TCP connection and a
// fully idle lane is already ready. No live request or WebSocket is moved.
pub(super) struct Affinity {
    pool: Weak<MuxPool>,
    lane: Weak<MuxLane>,
}

// A streamed response may have arrived for an ordinary Accept: */* request.
// Avoid sending subsequent downloads here, without moving the live request.
pub(super) struct StreamingLease(Arc<MuxLane>);

impl Drop for StreamingLease {
    fn drop(&mut self) {
        if self.0.streaming.fetch_sub(1, Ordering::Relaxed) == 1 {
            self.0.paths.wake_waiters();
        }
    }
}

impl Affinity {
    pub(super) fn protect(&self) -> Option<StreamingLease> {
        let lane = self.lane.upgrade()?;
        lane.streaming.fetch_add(1, Ordering::Relaxed);
        Some(StreamingLease(lane))
    }

    pub(super) fn has_spare(&self) -> bool {
        let Some(lane) = self.lane.upgrade() else { return true; };
        if !lane.accepts_open() || lane.streaming.load(Ordering::Relaxed) != 0 { return true; }
        if lane.active_count() < 2 { return false; }
        self.pool.upgrade().is_some_and(|pool| {
            pool.state.lock().unwrap().lanes.iter().any(|other| other.accepts_open() && other.active_count() == 0)
        })
    }
}

struct MuxPoolState {
    lanes: Vec<Arc<MuxLane>>,
    opening: usize,
    last_error: Option<StatusCode>,
}

pub(crate) struct MuxPool {
    state: Mutex<MuxPoolState>,
    lane_ready: Arc<Notify>,
}

impl Default for MuxPool {
    fn default() -> Self {
        Self {
            state: Mutex::new(MuxPoolState {
                lanes: Vec::new(),
                opening: 0,
                last_error: None,
            }),
            lane_ready: Arc::new(Notify::new()),
        }
    }
}

// The reservation belongs to the handshake, not to an individual browser.
// Dropping a handshake releases its slot even before the first poll.
struct Opening {
    pool: Arc<MuxPool>,
    completed: bool,
}

impl Drop for Opening {
    fn drop(&mut self) {
        if !self.completed {
            let mut state = self.pool.state.lock().unwrap();
            state.opening -= 1;
            self.pool.lane_ready.notify_waiters();
        }
    }
}

impl Opening {
    fn publish(mut self, result: Result<Arc<MuxLane>,StatusCode>) -> Result<(),StatusCode> {
        let status = result.as_ref().err().copied();
        self.completed = true;
        self.pool.finish_open(result);
        status.map_or(Ok(()),Err)
    }
}

impl MuxPool {
    fn complete_open(
        self: &Arc<Self>,
        handshake: impl std::future::Future<Output = Result<Arc<MuxLane>, StatusCode>> + Send + 'static,
    ) -> impl std::future::Future<Output = Result<(), StatusCode>> + Send + 'static {
        let opening = Opening { pool: self.clone(), completed: false };
        async move { opening.publish(handshake.await) }
    }

    fn prune_and_pick(&self, max_lanes: usize) -> (Option<Arc<MuxLane>>, bool) {
        let mut state = self.state.lock().unwrap();
        state.lanes.retain(|lane| lane.reusable());
        let alive_count = state.lanes.len();
        if alive_count == 0 {
            let should_open = state.opening == 0;
            if should_open {
                state.opening += 1;
                state.last_error = None;
            }
            return (None, should_open);
        }
        let mut total_active = 0usize;
        let mut best_idx = None;
        let mut best_load = (true, usize::MAX);
        for (i, lane) in state.lanes.iter().enumerate() {
            let load = lane.active_count();
            total_active += load;
            if !lane.accepts_open() { continue; }
            let cost = (lane.streaming.load(Ordering::Relaxed) > 0, load);
            if cost < best_load {
                best_load = cost;
                best_idx = Some(i);
            }
        }
        // A response disclosed streaming only after its request was committed.
        // Wait for spare capacity instead of placing the first competing bulk
        // request on that stream while the new socket is still dialing.
        if best_load.0 && alive_count < max_lanes {
            let open = state.opening == 0;
            if open { state.opening += 1; state.last_error = None; }
            return (None, open);
        }
        // The logical lanes keep their existing sessions while both paths
        // reconnect. Do not enqueue a fresh Open or POST into a known outage.
        let best = match best_idx {
            Some(i) => state.lanes[i].clone(),
            None => return (None, false),
        };
        // Scale out proactively when active streams grow so bulk downloads and
        // interactive requests spread across up to `max_lanes` TCP connections.
        let should_scale = alive_count + state.opening < max_lanes
            && total_active >= alive_count + state.opening;
        if should_scale {
            state.opening += 1;
        }
        (Some(best), should_scale)
    }

    async fn pick_or_wait(
        &self, limit: usize, stream: &CancellationToken, generation: &CancellationToken,
    ) -> Result<(Option<Arc<MuxLane>>, bool), StatusCode> {
        loop {
            if stream.is_cancelled() || generation.is_cancelled() {
                return Err(StatusCode::SERVICE_UNAVAILABLE);
            }
            // Subscribe before examining the pool. A path can return, an
            // opening can be cancelled or a lane can expire at any time.
            let changed = self.lane_ready.notified();
            let choice = self.prune_and_pick(limit);
            if choice.0.is_some() || choice.1 { return Ok(choice); }
            {
                let state = self.state.lock().unwrap();
                if state.lanes.is_empty() && state.opening == 0 {
                    if let Some(err) = state.last_error { return Err(err); }
                    continue;
                }
            }
            tokio::select! {
                _ = stream.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
                _ = generation.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
                _ = changed => {}
            }
        }
    }

    fn try_begin_prewarm(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.lanes.retain(|lane| lane.reusable());
        if state.lanes.is_empty() && state.opening == 0 {
            state.opening += 1;
            true
        } else {
            false
        }
    }

    fn finish_open(&self, outcome: Result<Arc<MuxLane>, StatusCode>) {
        let mut state = self.state.lock().unwrap();
        state.opening = state.opening.saturating_sub(1);
        match outcome {
            Ok(lane) => {
                state.lanes.push(lane);
                state.last_error = None;
            }
            Err(status) => {
                state.last_error = Some(status);
            }
        }
        self.lane_ready.notify_waiters();
    }
}

fn issue_ticket(
    state: &AppState, agent: &str, generation: u64, link: LinkTiming,
) -> (String, tunnel_pair::Dial<WebSocket, StatusCode>) {
    let ticket = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    let expires = Instant::now() + link.lane_open();
    state.tunnels.mux_tickets.lock().unwrap().insert(ticket.clone(), MuxTicket {
        agent: agent.to_owned(), generation, expires, tx,
    });
    let cleanup = MuxTicketCleanup { store: state.tunnels.clone(), ticket: ticket.clone() };
    let wait = async move {
        let _cleanup = cleanup;
        // One deadline includes both the upgrade and LaneReady.
        tokio::time::timeout_at(expires.into(), async {
            let mut socket = rx.await.map_err(|_| StatusCode::BAD_GATEWAY)??;
            match socket.recv().await {
                Some(Ok(Message::Binary(data))) if tunnel_mux::decode_header(&data, true)
                    .is_ok_and(|(h, _)| h.kind == MuxKind::LaneReady) => Ok(socket),
                _ => Err(StatusCode::BAD_GATEWAY),
            }
        }).await.map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
    };
    (ticket, Box::pin(wait))
}

async fn establish_lane(
    state: AppState, agent: String, generation: u64,
    generation_cancel: CancellationToken, group: Group, pool_ready: Arc<Notify>,
) -> Result<Arc<MuxLane>, StatusCode> {
    let inner = state.inner.read().await;
    let connection = inner.agents.get(&agent)
        .filter(|a| a.forward_generation == generation && a.status != AgentStatus::Offline)
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let link = connection.link;
    tracing::debug!(%agent, generation, ?link, ?group, "Opening web forward transport");
    let (ticket, primary) = issue_ticket(&state, &agent, generation, link);
    let epoch = connection.forward_instance.map(|_| connection.forward_epoch);
    let paired = group == Group::Pair && epoch.is_some();
    let (mirror, secondary) = if paired {
        let (token, dial) = issue_ticket(&state, &agent, generation, link);
        (Some(token), Some(dial))
    } else { (None, None) };
    let lane = uuid::Uuid::new_v4();
    let quic = epoch.and_then(|epoch| super::quic::repair(&state, &agent, generation, epoch, lane));
    let open = match epoch {
        Some(epoch) => HubMessage::TunnelStart { epoch, lane, ticket, mirror, quic: quic.is_some() },
        None => HubMessage::TunnelMuxOpen { ticket, compression: true, mirror: None },
    };
    if !inner.agents.send_to_agent(&agent, open) {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    drop(inner);
    let cancel = generation_cancel.child_token();
    let paths = resume::Paths::new(pool_ready);
    let repair = epoch.map(|epoch| -> resume::Repair<WebSocket> {
        let cancel = cancel.clone();
        let paths = paths.clone();
        let outage = Arc::new(Mutex::new(None::<tokio::time::Instant>));
        Arc::new(move |slot| {
            let (state, agent, cancel) = (state.clone(), agent.clone(), cancel.clone());
            let (paths, outage) = (paths.clone(),outage.clone());
            Box::pin(async move {
                // Emit once per outage, even if both slots are retrying while
                // the control registration is unavailable. Never log tickets.
                if !paths.available() {
                    let mut since = outage.lock().unwrap();
                    if since.is_none() {
                        *since = Some(tokio::time::Instant::now());
                        tracing::warn!(%agent, generation, %lane, ?group, "Forward paths unavailable");
                    }
                }
                let wait = {
                    let inner = state.inner.read().await;
                    let Some(peer) = inner.agents.get(&agent).filter(|a| a.forward_generation == generation
                        && a.forward_epoch == epoch && a.forward_instance.is_some() && a.status != AgentStatus::Offline)
                    else { return Err(()); };
                    let (ticket, wait) = issue_ticket(&state, &agent, generation, peer.link);
                    let request = HubMessage::TunnelRepair { epoch, lane, slot: slot as u8, ticket };
                    if !inner.agents.send_to_agent(&agent, request) { return Err(()); }
                    wait
                };
                let result = wait.await;
                tracing::debug!(%agent, generation, %lane, slot, connected = result.is_ok(), "Forward path repair");
                if result.is_ok() {
                    if let Some(start) = outage.lock().unwrap().take() {
                        tracing::info!(%agent, generation, %lane, ?group, slot,
                            repair_ms = start.elapsed().as_millis() as u64, "Forward path available again");
                    }
                }
                if matches!(result, Err(StatusCode::GONE)) { cancel.cancel(); }
                result.map_err(|_| ())
            })
        })
    });
    tokio::select! {
        _ = generation_cancel.cancelled() => Err(StatusCode::SERVICE_UNAVAILABLE),
        result = MuxLane::spawn(primary, secondary, cancel, link, repair, paths, quic) => result,
    }
}

/// Prewarm only after the Agent has confirmed a trusted forward.
pub fn prewarm(state: &AppState, agent: &str, generation: u64, link: LinkTiming, supports_pair: bool) {
    for streaming in [true, false] {
        let group = Group::select(link, supports_pair, streaming);
        if !streaming && group == Group::Shared { break; }
        let (generation_cancel, pool) = state.tunnels.generation_and_mux_pool(agent, generation, group);
        if !pool.try_begin_prewarm() { continue; }
        tokio::spawn(pool.complete_open(establish_lane(
            state.clone(), agent.to_owned(), generation, generation_cancel, group, pool.lane_ready.clone(),
        )));
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn open_stream(
    state: &AppState,
    agent: &str,
    generation: u64,
    port: u16,
    stream_cancel: CancellationToken,
    generation_cancel: CancellationToken,
    mut permit: OwnedSemaphorePermit,
    (group, pool, resumable): (Group, Arc<MuxPool>, bool),
) -> Result<(MuxStream, Affinity), StatusCode> {

    loop {
        if stream_cancel.is_cancelled() || generation_cancel.is_cancelled() {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }

        let (lane, should_open) = pool.pick_or_wait(group.limit(), &stream_cancel, &generation_cancel).await?;

        if should_open {
            let opening = pool.complete_open(establish_lane(
                state.clone(), agent.to_owned(), generation, generation_cancel.clone(),
                group, pool.lane_ready.clone(),
            ));
            if lane.is_some() {
                tokio::spawn(opening);
            } else {
                // Dropping a resumable browser request cannot strand an Agent lane
                // waiting for repair tickets for the next five minutes.
                // Only the bounded lane handshake continues, never the request.
                if resumable {
                    tokio::spawn(opening).await.map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
                } else {
                    opening.await?;
                }
                continue;
            }
        }
        if let Some(lane) = lane {
            // Repair may have waited minutes. Revalidate the original
            // registration and port before dispatching a local Open.
            let inner = state.inner.read().await;
            super::current_target(inner.agents.get(agent), generation, port)?;
            match lane.open_stream(port, stream_cancel.clone(), permit) {
                Ok(stream) => return Ok((stream, Affinity {
                    pool: Arc::downgrade(&pool), lane: Arc::downgrade(&lane),
                })),
                Err(returned_permit) => {
                    permit = returned_permit;
                    continue;
                }
            }
        }


    }
}

pub(super) fn reset_code_to_status(code: u8) -> StatusCode {
    if code == RST_PORT_NOT_TRUSTED {
        StatusCode::FORBIDDEN
    } else {
        StatusCode::BAD_GATEWAY
    }
}

#[cfg(test)]
mod scheduling_tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn memory_overgrant_resets_only_one_stream_and_cancellation_wakes_the_rest() {
        use tokio::io::{AsyncReadExt,AsyncWriteExt};
        let (tx,mut sent) = mpsc::channel(8);
        let (peer,rx) = mpsc::channel(8);
        let sink = futures_util::sink::unfold(tx, |tx,msg| async move {
            tx.send(msg).await.map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
            Ok(tx)
        });
        let source = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|msg| (Ok(msg),rx))
        });
        let cancel = CancellationToken::new();
        let transport: resume::Transport<Message> = (
            Box::pin(sink),Box::pin(source),Box::pin(std::future::pending()),
        );
        let lane = MuxLane::serve(transport,cancel.clone(),resume::Quality::new(LinkTiming::Extreme),
            Arc::new(AtomicBool::new(false)),true,resume::Paths::new(Arc::new(Notify::new())));
        let permits = Arc::new(tokio::sync::Semaphore::new(2));
        let open = || lane.open_stream(9012,cancel.child_token(),
            permits.clone().try_acquire_owned().unwrap()).unwrap();
        let mut a = open();
        let mut b = open();
        let test = async {
            for stream in [&a,&b] {
                let Message::Binary(raw) = sent.recv().await.unwrap() else { panic!("expected open"); };
                assert_eq!(raw.as_ref(),tunnel_mux::encode_open(stream.stream_id,9012));
            }
            peer.send(Message::Binary(tunnel_mux::encode_window_update(a.stream_id,u32::MAX).into())).await.unwrap();
            let Message::Binary(raw) = sent.recv().await.unwrap() else { panic!("expected reset"); };
            assert_eq!(raw.as_ref(),tunnel_mux::encode_rst(a.stream_id,RST_FLOW_CONTROL));
            assert!(a.read_u8().await.is_err());
            assert!(a.write_u8(1).await.is_err());
            drop(a);
            assert_eq!(permits.available_permits(),1);
            b.write_all(b"live").await.unwrap();
            let Message::Binary(raw) = sent.recv().await.unwrap() else { panic!("expected data"); };
            let (header,body) = tunnel_mux::decode_header(&raw,true).unwrap();
            assert_eq!(header.stream_id,b.stream_id);
            assert_eq!(body,b"live");
            peer.send(Message::Binary(raw)).await.unwrap();
            let mut buf = [0;4];
            b.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf,b"live");
            let revoke = async {
                tokio::time::sleep(Duration::from_secs(1)).await;
                cancel.cancel();
            };
            let (read,()) = tokio::join!(b.read_u8(),revoke);
            assert!(read.is_err());
            drop(b);
            assert_eq!(permits.available_permits(),2);
            assert_eq!(lane.active_count(),0);
        };
        tokio::time::timeout(Duration::from_secs(5),test).await.unwrap();
    }

    #[test]
    fn memory_discard_removes_all_pending_work_even_if_the_writer_is_blocked() {
        let (outbound,_rx) = LaneOutbound::new();
        for id in 1..=10000 {
            assert!(outbound.push_stream_item(id,Message::Binary(Bytes::new()),1,id%2==0));
            outbound.discard(id);
        }
        let state = outbound.fair.lock().unwrap();
        assert!(state.queues.is_empty() && state.enqueued.is_empty());
        assert!(state.interactive_ring.is_empty() && state.bulk_ring.is_empty());
    }

    #[tokio::test]
    async fn cancelled_first_open_allows_another_request_to_establish_a_lane() {
        let state = AppState::new(&crate::config::HubConfig {
            listen_addr: "127.0.0.1:0".parse().unwrap(), agent_token_hash: "fake".into(), users: vec![],
            ssh_hosts: vec![],
        }, false);
        let (tx, mut rx) = mpsc::channel(8);
        let generation = {
            let mut inner = state.inner.write().await;
            inner.agents.register("a".into(), "mock".into(), tx, Arc::new(Notify::new()),
                0, vec![], 0, vec![], Default::default(), None);
            inner.agents.get("a").unwrap().connection_id
        };
        let generation_cancel = CancellationToken::new();
        let permits = Arc::new(tokio::sync::Semaphore::new(2));
        let open = || {
            let state = state.clone();
            let generation_cancel = generation_cancel.clone();
            let permit = permits.clone().try_acquire_owned().unwrap();
            tokio::spawn(async move {
                open_stream(&state, "a", generation, 8080, generation_cancel.child_token(),
                    generation_cancel, permit,
                    (Group::Shared,state.tunnels.mux_pool("a",generation,Group::Shared),false)).await.err()
            })
        };
        let first = open();
        assert!(matches!(rx.recv().await, Some(HubMessage::TunnelMuxOpen { .. })));
        let waiting = open();
        tokio::task::yield_now().await;
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        let next = tokio::time::timeout(Duration::from_secs(1), rx.recv()).await;
        let Ok(Some(HubMessage::TunnelMuxOpen { ticket, .. })) = next else {
            panic!("the cancelled opening left all following forwards waiting");
        };
        state.tunnels.fail(&ticket, "a", generation, "refused");
        assert_eq!(waiting.await.unwrap(), Some(StatusCode::BAD_GATEWAY));
        assert_eq!(permits.available_permits(), 2);
        assert!(state.tunnels.mux_tickets.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn exhausted_ids_drain_without_reuse_or_aborting_live_streams() {
        let lane = lane(0);
        lane.next_stream_id.store(u32::MAX - 1, Ordering::Release);
        let permits = Arc::new(tokio::sync::Semaphore::new(2));
        let open = || lane.open_stream(9012, CancellationToken::new(),
            permits.clone().try_acquire_owned().unwrap());
        let last = open().unwrap();
        assert_eq!(last.stream_id, u32::MAX - 1);
        assert!(open().is_err());
        assert!(lane.reusable() && !lane.accepts_open());
        drop(last);
        assert!(!lane.reusable());
        assert!(lane.cancel.is_cancelled());
        assert_eq!(permits.available_permits(),2);
    }

    fn lane(streams: usize) -> Arc<MuxLane> {
        Arc::new(MuxLane {
            paths: resume::Paths::new(Arc::new(Notify::new())),
            quality: resume::Quality::new(LinkTiming::Normal), streaming: AtomicUsize::new(0), degraded: Arc::new(false.into()),
            alive: AtomicBool::new(true),
            next_stream_id: AtomicU32::new(1),
            active_streams: AtomicUsize::new(streams),
            outbound: LaneOutbound::new().0,
            streams: Arc::new(Mutex::new(HashMap::new())),
            cancel: CancellationToken::new(),
        })
    }

    #[tokio::test(start_paused = true)]
    async fn cancelled_browser_leaves_one_shared_handshake_and_no_application_stream() {
        let pool = Arc::new(MuxPool::default());
        assert!(pool.try_begin_prewarm());
        let (send,recv) = oneshot::channel();
        let handshake = pool.complete_open(async move { recv.await.unwrap() });
        let waiter = tokio::spawn(async move { tokio::spawn(handshake).await.unwrap() });
        tokio::task::yield_now().await;
        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        assert!(!pool.try_begin_prewarm());
        let next = CancellationToken::new();
        let wait = pool.pick_or_wait(1,&next,&next);
        tokio::pin!(wait);
        assert!(futures_util::poll!(&mut wait).is_pending());
        assert!(send.send(Ok(lane(0))).is_ok());
        let (selected,opening) = tokio::time::timeout(Duration::from_secs(2),wait).await.unwrap().unwrap();
        assert!(!opening);
        assert_eq!(selected.unwrap().active_count(),0);
        assert_eq!(pool.state.lock().unwrap().opening,0);

        let cold = Arc::new(MuxPool::default());
        assert!(cold.try_begin_prewarm());
        drop(cold.complete_open(std::future::pending()));
        assert!(cold.try_begin_prewarm());
    }

    #[tokio::test(start_paused = true)]
    async fn disconnected_lane_retains_sessions_but_waits_for_a_path_before_new_opens() {
        let pool = Arc::new(MuxPool::default());
        let mut live = lane(1);
        Arc::get_mut(&mut live).unwrap().paths = resume::Paths::new(pool.lane_ready.clone());
        let a = live.paths.attach();
        let b = live.paths.attach();
        pool.finish_open(Ok(live.clone()));
        drop(a);
        assert!(live.accepts_open());
        drop(b);
        assert!(live.is_alive());
        assert!(!live.accepts_open());
        let permits = Arc::new(tokio::sync::Semaphore::new(1));
        let permit = permits.clone().try_acquire_owned().unwrap();
        assert!(live.open_stream(9012,CancellationToken::new(),permit).is_err());
        assert_eq!(permits.available_permits(),1);
        let generation = CancellationToken::new();
        let request = generation.child_token();
        let waiting = pool.pick_or_wait(1,&request,&generation);
        tokio::pin!(waiting);
        assert!(futures_util::poll!(&mut waiting).is_pending());
        request.cancel();
        assert_eq!(waiting.await.err(), Some(StatusCode::SERVICE_UNAVAILABLE));
        assert_eq!(live.active_count(),1);
        let next = generation.child_token();
        let retry = pool.pick_or_wait(1,&next,&generation);
        tokio::pin!(retry);
        assert!(futures_util::poll!(&mut retry).is_pending());
        let repaired = live.paths.attach();
        let (chosen,open) = tokio::time::timeout(Duration::from_secs(1),retry).await.unwrap().unwrap();
        assert!(!open && Arc::ptr_eq(&chosen.unwrap(),&live));
        drop(repaired);
        let spare = lane(4);
        pool.finish_open(Ok(spare.clone()));
        let (chosen,open) = pool.prune_and_pick(2);
        assert!(!open && Arc::ptr_eq(&chosen.unwrap(),&spare));
        assert_eq!(pool.state.lock().unwrap().lanes.len(),2);
    }

    #[test]
    fn implicit_stream_reserves_an_independent_lane_before_the_first_bulk_request() {
        let pool = Arc::new(MuxPool::default());
        let live = lane(1);
        pool.finish_open(Ok(live.clone()));
        let lease = Affinity { lane: Arc::downgrade(&live), pool: Arc::downgrade(&pool) }.protect();
        assert!(lease.is_some());
        let (choice, open) = pool.prune_and_pick(2);
        assert!(choice.is_none() && open);
        let (choice, open) = pool.prune_and_pick(2);
        assert!(choice.is_none() && !open);
        let other = lane(0);
        pool.finish_open(Ok(other.clone()));
        assert!(Arc::ptr_eq(&pool.prune_and_pick(2).0.unwrap(), &other));
        drop(lease);
        assert_eq!(live.streaming.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn control_pressure_fails_closed_instead_of_losing_a_reset() {
        let (outbound, rx) = LaneOutbound::new();
        for _ in 0..=rx.max_capacity() { outbound.send_rst(1, RST_CLOSED); }
        assert_eq!(rx.len(), rx.max_capacity());
        tokio::time::timeout(Duration::from_secs(1), outbound.overflow.notified()).await.unwrap();
    }

    #[test]
    fn degraded_pair_is_renewed_after_its_last_stream_exits() {
        let pool = MuxPool::default();
        let active = lane(1);
        active.degraded.store(true, Ordering::Release);
        active.next_stream_id.store(3, Ordering::Relaxed);
        pool.finish_open(Ok(active.clone()));
        assert!(pool.prune_and_pick(1).0.is_some());
        assert!(!active.cancel.is_cancelled());
        active.active_streams.store(0, Ordering::Relaxed);
        let (picked, should_open) = pool.prune_and_pick(1);
        assert!(picked.is_none() && should_open);
        assert!(active.cancel.is_cancelled());
    }

    #[test]
    fn paired_streaming_respects_rolling_upgrades_and_the_physical_socket_cap() {
        for cap in 1..=8 {
            assert_eq!(Group::plan(LinkTiming::Normal, false, true, cap), Group::Shared);
            assert_eq!(Group::plan(LinkTiming::Normal, true, true, cap), Group::plan(LinkTiming::Slow, true, true, cap));
            for supported in [false, true] {
                let ordinary = Group::plan(LinkTiming::Slow, supported, false, cap);
                let stream = Group::plan(LinkTiming::Slow, supported, true, cap);
                if cap == 1 {
                    assert_eq!((ordinary, stream), (Group::Shared, Group::Shared));
                } else {
                    assert_ne!(ordinary, stream);
                    let copies = if supported && cap >= 3 { 2 } else { 1 };
                    assert_eq!(stream == Group::Pair, copies == 2);
                    assert_eq!(ordinary.limit() + copies, cap);
                }
            }
        }
        let pool = MuxPool::default();
        assert!(pool.try_begin_prewarm());
        assert!(!pool.try_begin_prewarm());
        pool.finish_open(Err(StatusCode::BAD_GATEWAY));
        assert!(pool.try_begin_prewarm());
    }

    #[test]
    fn warm_reuse_yields_only_to_a_ready_spare_of_the_same_generation() {
        let pool = Arc::new(MuxPool::default());
        let busy = lane(3);
        let spare = lane(0);
        pool.finish_open(Ok(busy.clone()));
        let affinity = Affinity { pool: Arc::downgrade(&pool), lane: Arc::downgrade(&busy) };
        assert!(!affinity.has_spare());
        pool.finish_open(Ok(spare.clone()));
        assert!(affinity.has_spare());
        let (selected, _) = pool.prune_and_pick(max_mux_lanes());
        assert!(Arc::ptr_eq(&selected.unwrap(), &spare));
        busy.active_streams.store(1, Ordering::Relaxed);
        assert!(!affinity.has_spare());
        busy.active_streams.store(2, Ordering::Relaxed);
        spare.cancel.cancel();
        assert!(!affinity.has_spare());
        drop(pool);
        assert!(!affinity.has_spare());
    }
}
