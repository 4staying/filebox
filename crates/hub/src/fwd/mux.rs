//! Hub-side multi-lane multiplexed WebSocket transport for web port forwarding.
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
use filebox_protocol::tunnel_mux::{
    self, AdaptiveCompressor, MuxKind, MUX_HEADER_LEN, MUX_INITIAL_WINDOW,
    MUX_INTERACTIVE_THRESHOLD, MUX_MAX_DATA_CHUNK, MUX_MAX_WINDOW, RST_CLOSED, RST_FLOW_CONTROL,
    RST_PORT_NOT_TRUSTED,
};

use crate::agent_registry::AgentStatus;
use crate::state::AppState;

const DEFAULT_MAX_MUX_LANES: usize = 4;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const READ_IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const WRITE_FLUSH_TIMEOUT: Duration = Duration::from_secs(25);
const LANE_OPEN_TIMEOUT: Duration = Duration::from_secs(30);
const COALESCE_MAX_FRAMES: usize = 16;
const COALESCE_MAX_BYTES: usize = 256 * 1024;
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
    inbound_tx: mpsc::UnboundedSender<InboundEvent>,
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
    control_tx: mpsc::UnboundedSender<Message>,
    fair: Mutex<FairQueueState>,
    fair_notify: Notify,
}

impl LaneOutbound {
    fn new() -> (Arc<Self>, mpsc::UnboundedReceiver<Message>) {
        let (control_tx, control_rx) = mpsc::unbounded_channel();
        let outbound = Arc::new(Self {
            control_tx,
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
        let _ = self.control_tx.send(msg);
    }

    fn send_rst(&self, stream_id: u32, code: u8) {
        let waker = {
            let mut state = self.fair.lock().unwrap();
            if state.queues.remove(&stream_id).is_some() {
                state.enqueued.remove(&stream_id);
            }
            state.write_wakers.remove(&stream_id)
        };
        if let Some(w) = waker {
            w.wake();
        }
        let _ = self
            .control_tx
            .send(Message::Binary(tunnel_mux::encode_rst(stream_id, code).into()));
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

    fn active_count(&self) -> usize {
        self.active_streams.load(Ordering::Relaxed)
    }

    fn spawn(socket: WebSocket, generation_cancel: CancellationToken) -> Arc<Self> {
        let (outbound, mut control_rx) = LaneOutbound::new();
        let lane = Arc::new(Self {
            alive: AtomicBool::new(true),
            next_stream_id: AtomicU32::new(1),
            active_streams: AtomicUsize::new(0),
            outbound: outbound.clone(),
            streams: Arc::new(Mutex::new(HashMap::new())),
            cancel: generation_cancel.child_token(),
        });

        let lane_driver = lane.clone();
        tokio::spawn(async move {
            let (mut sink, mut source) = socket.split();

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

                    let (first_msg, mut batch_bytes) = first;
                    let mut batch_frames = 1usize;
                    sink.feed(first_msg).await.map_err(io::Error::other)?;

                    while batch_frames < COALESCE_MAX_FRAMES && batch_bytes < COALESCE_MAX_BYTES {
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

                    tokio::time::timeout(WRITE_FLUSH_TIMEOUT, sink.flush())
                        .await
                        .map_err(io::Error::other)?
                        .map_err(io::Error::other)?;
                }
            };

            let reader_outbound = lane_driver.outbound.clone();
            let reader_streams = lane_driver.streams.clone();
            let reader = async move {
                loop {
                    let frame = tokio::time::timeout(READ_IDLE_TIMEOUT, source.next())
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
                                            if prev.is_err() {
                                                entry.cancelled.store(true, Ordering::Release);
                                                entry.reset_code.store(RST_FLOW_CONTROL, Ordering::Release);
                                                let _ = entry.inbound_tx.send(InboundEvent::Rst(RST_FLOW_CONTROL));
                                                if let Some(w) = entry.write_waker.lock().unwrap().take() {
                                                    w.wake();
                                                }
                                                true
                                            } else {
                                                let _ = entry.inbound_tx.send(InboundEvent::Data {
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
                                        let _ = entry.inbound_tx.send(InboundEvent::Fin);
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
                                        let _ = entry.inbound_tx.send(InboundEvent::Rst(code));
                                        if let Some(w) = entry.write_waker.lock().unwrap().take() {
                                            w.wake();
                                        }
                                    }
                                }
                                MuxKind::WindowUpdate => {
                                    let inc = tunnel_mux::decode_window_increment(payload)
                                        .map_err(io::Error::other)?;
                                    let wake = {
                                        let map = reader_streams.lock().unwrap();
                                        map.get(&header.stream_id).and_then(|entry| {
                                            entry.send_window.fetch_add(inc as usize, Ordering::AcqRel);
                                            entry.write_waker.lock().unwrap().take()
                                        })
                                    };
                                    if let Some(w) = wake {
                                        w.wake();
                                    }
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
                _ = writer => {}
                _ = reader => {}
            }

            // Tear down lane and wake every stream attached to it.
            lane_driver.alive.store(false, Ordering::Release);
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
        if !self.is_alive() {
            return Err(permit);
        }
        let stream_id = loop {
            let id = self.next_stream_id.fetch_add(1, Ordering::Relaxed);
            if id != 0 {
                break id;
            }
        };

        let (inbound_tx, inbound_rx) = mpsc::unbounded_channel();
        let send_window = Arc::new(AtomicUsize::new(MUX_INITIAL_WINDOW as usize));
        let write_waker = Arc::new(Mutex::new(None));
        let recv_budget = Arc::new(AtomicUsize::new(MUX_INITIAL_WINDOW as usize));
        let cancelled = Arc::new(AtomicBool::new(false));
        let reset_code = Arc::new(AtomicU8::new(RST_NONE));

        {
            let mut map = self.streams.lock().unwrap();
            if !self.is_alive() {
                return Err(permit);
            }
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

        self.active_streams.fetch_add(1, Ordering::Relaxed);
        // 0-RTT Open: queued on the control plane, which always drains ahead of
        // the stream's first Data frame and coalesces into the same WS flush.
        self.outbound
            .send_control(Message::Binary(tunnel_mux::encode_open(stream_id, port).into()));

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
        })
    }
}

pub(super) struct MuxStream {
    lane: Arc<MuxLane>,
    stream_id: u32,
    inbound_rx: mpsc::UnboundedReceiver<InboundEvent>,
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
}

impl Drop for MuxStream {
    fn drop(&mut self) {
        self.lane.active_streams.fetch_sub(1, Ordering::Relaxed);
        self.lane.streams.lock().unwrap().remove(&self.stream_id);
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
                    if this.consumed_since_update >= this.target_window / 2 {
                        let mut increment = this.consumed_since_update;
                        if this.window_started.elapsed() < Duration::from_millis(500)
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

        let chunk_len = buf.len().min(MUX_MAX_DATA_CHUNK).min(avail);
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

impl Affinity {
    pub(super) fn has_spare(&self) -> bool {
        let Some(lane) = self.lane.upgrade() else { return false; };
        if lane.active_count() < 2 { return false; }
        self.pool.upgrade().is_some_and(|pool| {
            pool.state.lock().unwrap().lanes.iter().any(|other| other.is_alive() && other.active_count() == 0)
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
    lane_ready: Notify,
}

impl Default for MuxPool {
    fn default() -> Self {
        Self {
            state: Mutex::new(MuxPoolState {
                lanes: Vec::new(),
                opening: 0,
                last_error: None,
            }),
            lane_ready: Notify::new(),
        }
    }
}

// Unlike prewarm and scale-out, the first cold open is polled by a browser
// request. Its future can disappear during either handshake await. Leave the
// next waiter free to open a lane, without reporting a peer failure.
struct ColdOpen<'a> {
    pool: &'a MuxPool,
    completed: bool,
}

impl Drop for ColdOpen<'_> {
    fn drop(&mut self) {
        if !self.completed {
            let mut state = self.pool.state.lock().unwrap();
            state.opening -= 1;
            self.pool.lane_ready.notify_waiters();
        }
    }
}

impl MuxPool {
    fn prune_and_pick(&self) -> (Option<Arc<MuxLane>>, bool) {
        let max_lanes = max_mux_lanes();
        let mut state = self.state.lock().unwrap();
        state.lanes.retain(|lane| lane.is_alive());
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
        let mut best_idx = 0usize;
        let mut best_load = usize::MAX;
        for (i, lane) in state.lanes.iter().enumerate() {
            let load = lane.active_count();
            total_active += load;
            if load < best_load {
                best_load = load;
                best_idx = i;
            }
        }
        let best = state.lanes[best_idx].clone();
        // Scale out proactively when active streams grow so bulk downloads and
        // interactive requests spread across up to `max_lanes` TCP connections.
        let should_scale = alive_count + state.opening < max_lanes
            && total_active >= alive_count + state.opening;
        if should_scale {
            state.opening += 1;
        }
        (Some(best), should_scale)
    }

    fn try_begin_prewarm(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.lanes.retain(|lane| lane.is_alive());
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

async fn establish_lane(
    state: AppState,
    agent: String,
    generation: u64,
    generation_cancel: CancellationToken,
) -> Result<Arc<MuxLane>, StatusCode> {
    let ticket = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    state.tunnels.mux_tickets.lock().unwrap().insert(
        ticket.clone(),
        MuxTicket {
            agent: agent.clone(),
            generation,
            expires: Instant::now() + LANE_OPEN_TIMEOUT,
            tx,
        },
    );
    let _cleanup = MuxTicketCleanup {
        store: state.tunnels.clone(),
        ticket: ticket.clone(),
    };

    {
        let inner = state.inner.read().await;
        let online = inner
            .agents
            .get(&agent)
            .is_some_and(|a| a.connection_id == generation && a.status != AgentStatus::Offline);
        if !online {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        if !inner
            .agents
            .send_to_agent(&agent, HubMessage::TunnelMuxOpen { ticket, compression: true })
        {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
    }

    let mut socket = tokio::select! {
        _ = generation_cancel.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
        result = tokio::time::timeout(LANE_OPEN_TIMEOUT, rx) => {
            result
                .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
                .map_err(|_| StatusCode::BAD_GATEWAY)??
        }
    };

    let ready = tokio::select! {
        _ = generation_cancel.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
        frame = tokio::time::timeout(LANE_OPEN_TIMEOUT, socket.recv()) => frame,
    };
    let is_ready = matches!(
        ready,
        Ok(Some(Ok(Message::Binary(ref data))))
            if tunnel_mux::decode_header(data, true)
                .is_ok_and(|(h, _)| h.kind == MuxKind::LaneReady)
    );
    if !is_ready {
        return Err(StatusCode::BAD_GATEWAY);
    }

    Ok(MuxLane::spawn(socket, generation_cancel))
}

/// Proactively opens the first mux lane when an agent with trusted forwards connects
/// so the very first browser page load runs at 1.0 RTT instead of waiting for a lane handshake.
pub fn prewarm(state: &AppState, agent: &str, generation: u64) {
    let (generation_cancel, pool) = state.tunnels.generation_and_mux_pool(agent, generation);
    if !pool.try_begin_prewarm() {
        return;
    }
    let state = state.clone();
    let agent = agent.to_string();
    tokio::spawn(async move {
        let outcome = establish_lane(state, agent, generation, generation_cancel).await;
        pool.finish_open(outcome);
    });
}

pub(super) async fn open_stream(
    state: &AppState,
    agent: &str,
    generation: u64,
    port: u16,
    stream_cancel: CancellationToken,
    generation_cancel: CancellationToken,
    mut permit: OwnedSemaphorePermit,
) -> Result<(MuxStream, Affinity), StatusCode> {
    let pool = state.tunnels.mux_pool(agent, generation);

    loop {
        if stream_cancel.is_cancelled() || generation_cancel.is_cancelled() {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }

        let (lane, should_open) = pool.prune_and_pick();

        if let Some(lane) = lane {
            if should_open {
                let bg_state = state.clone();
                let bg_agent = agent.to_string();
                let bg_gen_cancel = generation_cancel.clone();
                let bg_pool = pool.clone();
                tokio::spawn(async move {
                    let outcome =
                        establish_lane(bg_state, bg_agent, generation, bg_gen_cancel).await;
                    bg_pool.finish_open(outcome);
                });
            }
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

        if should_open {
            let mut opening = ColdOpen { pool: &pool, completed: false };
            let outcome = establish_lane(
                state.clone(),
                agent.to_string(),
                generation,
                generation_cancel.clone(),
            )
            .await;
            let status = outcome.as_ref().err().copied();
            opening.completed = true;
            pool.finish_open(outcome);
            if let Some(err) = status {
                return Err(err);
            }
            continue;
        }

        // Another request is already opening lane 0; wait for it (single-flight).
        let notified = pool.lane_ready.notified();
        {
            let guard = pool.state.lock().unwrap();
            if !guard.lanes.is_empty() || guard.opening == 0 {
                if guard.lanes.is_empty() {
                    if let Some(err) = guard.last_error {
                        return Err(err);
                    }
                }
                continue;
            }
        }
        tokio::select! {
            _ = stream_cancel.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
            _ = generation_cancel.cancelled() => return Err(StatusCode::SERVICE_UNAVAILABLE),
            _ = notified => {}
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

    #[tokio::test]
    async fn cancelled_first_open_allows_another_request_to_establish_a_lane() {
        let state = AppState::new(&crate::config::HubConfig {
            listen_addr: "127.0.0.1:0".parse().unwrap(), agent_token_hash: "fake".into(), users: vec![],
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
                    generation_cancel, permit).await.err()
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

    fn lane(streams: usize) -> Arc<MuxLane> {
        Arc::new(MuxLane {
            alive: AtomicBool::new(true),
            next_stream_id: AtomicU32::new(1),
            active_streams: AtomicUsize::new(streams),
            outbound: LaneOutbound::new().0,
            streams: Arc::new(Mutex::new(HashMap::new())),
            cancel: CancellationToken::new(),
        })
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
        let (selected, _) = pool.prune_and_pick();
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
