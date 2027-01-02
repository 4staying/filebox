//! Resumable forward v3. WSS and QUIC share one bounded replay journal,
//! with separate sequence and ACK counters per stream and direction. The
//! lifetime of a loopback application socket is independent of path repair.
mod journal;
mod quic_path;
use journal::{Journal, QUIC};
use crate::forward_quic::Connection;
use crate::{link::LinkTiming, tunnel_mux::MUX_MAX_WS_MESSAGE, tunnel_pair::{Dial, Reader, Writer}};
use futures_util::{future::BoxFuture, Sink, SinkExt, Stream, StreamExt};
use std::{collections::VecDeque, io, sync::{Arc, Mutex}, time::Duration};

// Measure actual enqueue-to-cumulative-ACK delay, including queueing and
// retransmission. React to deterioration immediately, recover conservatively.
#[derive(Clone)]
pub struct Quality(Arc<Mutex<(LinkTiming, u8)>>);
impl Quality {
    pub fn new(initial: LinkTiming) -> Self { Self(Arc::new(Mutex::new((initial, 0)))) }
    pub fn current(&self) -> LinkTiming { self.0.lock().unwrap().0 }
    pub fn chunk_bytes(&self) -> usize { self.current().chunk_bytes() }
    pub fn observe(&self, delay: Duration) {
        let sample = LinkTiming::from_round_trip(delay);
        let mut q = self.0.lock().unwrap();
        if sample.chunk_bytes() < q.0.chunk_bytes() {
            *q = (sample, 0);
        } else if sample == q.0 {
            q.1 = 0;
        } else {
            q.1 += 1;
            if q.1 >= 8 {
                *q = (if q.0 == LinkTiming::Extreme { LinkTiming::Slow } else { LinkTiming::Normal }, 0);
            }
        }
    }
}
use tokio::{sync::{mpsc, Notify}, time::{Instant, sleep, timeout}};

pub const CONTROL_GRACE: Duration = Duration::from_secs(180);
pub const RECOVERY: Duration = Duration::from_secs(300);
pub const HEADER: usize = 21;
pub const MAX_MESSAGE: usize = MUX_MAX_WS_MESSAGE + HEADER;
const MAX_BYTES: usize = 4 * 1024 * 1024 + MUX_MAX_WS_MESSAGE;
const MAX_FRAMES: usize = 4096;
const HEARTBEAT: Duration = Duration::from_secs(12);

pub type Repair<S> = Arc<dyn Fn(usize) -> Dial<S, ()> + Send + Sync>;
pub type Transport<M> = (Writer<M>, Reader<M>, BoxFuture<'static, ()>);

/// An established logical lane retains its application streams during
/// repair. The Hub can route *new* streams only while a path is attached.
/// None represents the already-connected socket before its first driver poll.
pub struct Paths {
    attached: Mutex<Option<usize>>,
    ready: Arc<Notify>,
}

impl Paths {
    pub fn new(ready: Arc<Notify>) -> Arc<Self> {
        Arc::new(Self { attached: Mutex::new(None), ready })
    }

    pub fn available(&self) -> bool { *self.attached.lock().unwrap() != Some(0) }

    pub fn attach(self: &Arc<Self>) -> Attached {
        let mut count = self.attached.lock().unwrap();
        *count = Some(count.unwrap_or(0) + 1);
        drop(count);
        self.ready.notify_waiters();
        Attached(self.clone())
    }

    pub fn wake_waiters(&self) { self.ready.notify_waiters(); }
}

#[must_use]
pub struct Attached(Arc<Paths>);

impl Drop for Attached {
    fn drop(&mut self) {
        let mut count = self.0.attached.lock().unwrap();
        *count = Some(count.expect("attached path") - 1);
        drop(count);
        self.0.wake_waiters();
    }
}

pub struct Codec<M> {
    pub data: fn(&M) -> Option<&[u8]>,
    pub binary: fn(Vec<u8>) -> M,
    pub heartbeat: fn() -> M,
    pub closed: fn(&M) -> bool,
}

#[derive(Default)]
struct Window {
    outstanding: VecDeque<(Instant, Arc<[u8]>)>,
    bytes: usize,
    acked: u64,
    delivered: u64,
    last_progress: Option<Instant>,
}

impl Window {
    fn push(&mut self, bytes: &[u8]) -> bool {
        if self.outstanding.len() >= MAX_FRAMES || self.bytes + bytes.len() > MAX_BYTES { return false; }
        self.last_progress.get_or_insert_with(Instant::now);
        self.bytes += bytes.len();
        self.outstanding.push_back((Instant::now(), Arc::from(bytes)));
        true
    }

    fn acknowledge(&mut self, ack: u64, quality: &Quality) -> io::Result<bool> {
        if ack <= self.acked { return Ok(false); } // late copy
        if ack - self.acked > self.outstanding.len() as u64 { return Err(invalid()); }
        quality.observe(self.outstanding.front().unwrap().0.elapsed());
        while self.acked < ack {
            self.bytes -= self.outstanding.pop_front().unwrap().1.len();
            self.acked += 1;
        }
        self.last_progress = (!self.outstanding.is_empty()).then(Instant::now);
        Ok(true)
    }
}

#[derive(Default)]
struct Shared {
    journal: Mutex<Journal>,
    writers: Notify,
    changed: Notify,
}

fn invalid() -> io::Error { io::Error::new(io::ErrorKind::InvalidData, "invalid mux resume frame") }

fn encode(id: u32, seq: u64, ack: u64, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER + body.len());
    out.push(3);
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&seq.to_be_bytes());
    out.extend_from_slice(&ack.to_be_bytes());
    out.extend_from_slice(body);
    out
}

fn decode(raw: &[u8]) -> io::Result<(u32, u64, u64, &[u8])> {
    if !(HEADER..=MAX_MESSAGE).contains(&raw.len()) || raw[0] != 3 { return Err(invalid()); }
    let id = u32::from_be_bytes(raw[1..5].try_into().unwrap());
    let seq = u64::from_be_bytes(raw[5..13].try_into().unwrap());
    let ack = u64::from_be_bytes(raw[13..21].try_into().unwrap());
    if (seq == 0) != (raw.len() == HEADER) || (id == 0 && (seq != 0 || ack != 0)) {
        return Err(invalid());
    }
    Ok((id, seq, ack, &raw[HEADER..]))
}

struct Online {
    shared: Arc<Shared>,
    slot: usize,
    _guard: Option<Attached>,
}
impl Drop for Online {
    fn drop(&mut self) {
        self.shared.journal.lock().unwrap().detach(self.slot);
        self.shared.changed.notify_waiters();
    }
}

impl Shared {
    fn attach(self: &Arc<Self>, slot: usize, paths: Option<&Arc<Paths>>) -> Online {
        self.journal.lock().unwrap().attach(slot);
        self.changed.notify_waiters();
        self.writers.notify_one();
        Online { shared: self.clone(), slot, _guard: paths.map(Paths::attach) }
    }

    fn wake(&self) {
        self.changed.notify_waiters();
        self.writers.notify_one();
    }

    async fn receive<M>(&self, raw: &[u8], tx: &mpsc::Sender<M>, codec: &Codec<M>, quality: &Quality) -> io::Result<()> {
        if raw.len() == HEADER {
            let reset = self.journal.lock().unwrap().dispatch(raw, quality)?;
            if let Some(frame) = reset {
                self.wake();
                return tx.send((codec.binary)(frame)).await.map_err(|_| invalid());
            }
            // During a long one-way transfer the only incoming frames may
            // be ACKs. They prove liveness, never enqueue new WS frames, and
            // must not wake both write_path loops for futile BTreeMap scans.
            let _ = tx.try_send((codec.heartbeat)());
            return Ok(());
        }
        // Reserve before committing delivery. Queue insertion and the
        // ACK update are synchronous under the same lock across paths.
        let permit = tx.reserve().await.map_err(|_| invalid())?;
        let body = self.journal.lock().unwrap().dispatch(raw, quality)?;
        if let Some(body) = body {
            permit.send((codec.binary)(body));
        }
        self.wake();
        Ok(())
    }
}

async fn write_path<M, W: Sink<M> + Unpin>(
    mut sink: W, state: &Shared, slot: usize, codec: &Codec<M>, quality: &Quality,
) -> io::Result<()> {
    let mut after = 0;
    let mut heartbeat = Instant::now() + HEARTBEAT;
    loop {
        let changed = state.changed.notified();
        let mut wait = heartbeat;
        let next = state.journal.lock().unwrap().next_ws(slot, &mut after, quality.current(), &mut wait);
        let frame = match next {
            Some(frame) => frame,
            None if heartbeat <= Instant::now() => encode(0, 0, 0, &[]),
            None => {
                tokio::select! { _ = changed => {}, _ = tokio::time::sleep_until(wait) => {} }
                continue;
            }
        };
        // Coalesce only records that are ready now. In particular a sequence
        // of tiny SSE/WS events must not pay a blocked flush per event.
        let write = async {
            let mut size = frame.len();
            sink.feed((codec.binary)(frame)).await?;
            for _ in 1..16 {
                if size >= quality.chunk_bytes() { break; }
                let next = state.journal.lock().unwrap().next_ws(slot, &mut after, quality.current(), &mut wait);
                let Some(next) = next else { break; };
                size += next.len();
                sink.feed((codec.binary)(next)).await?;
            }
            sink.flush().await
        };
        timeout(quality.current().lane_write(), write).await?
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        heartbeat = Instant::now() + HEARTBEAT;
    }
}

async fn read_path<M, R, E>(
    mut source: R, state: &Shared, tx: &mpsc::Sender<M>, codec: &Codec<M>, quality: &Quality,
) -> io::Result<()>
where R: Stream<Item = Result<M, E>> + Unpin {
    while let Some(Ok(message)) = timeout(quality.current().lane_idle(), source.next()).await? {
        if (codec.closed)(&message) { break; }
        if let Some(raw) = (codec.data)(&message) { state.receive(raw, tx, codec, quality).await?; }
    }
    Ok(())
}

struct Lane<S, M> {
    state: Arc<Shared>,
    tx: mpsc::Sender<M>,
    codec: Codec<M>,
    repair: Repair<S>,
    passive: bool,
    paths: Option<Arc<Paths>>,
    quality: Quality,
}

impl<S, M> Lane<S, M> {
    async fn run<E, X>(&self, slot: usize, first: Option<Dial<S, E>>)
    where S: Sink<M, Error = X> + Stream<Item = Result<M, X>> + Unpin {
        let mut current = match first { Some(dial) => dial.await.ok(), None => None };
        let mut delay = 250;
        loop {
            // A fresh Hub ticket supersedes an Agent socket even when only
            // the Hub detected the half-open. Keep polling the ticket future
            // if the old read/write ends while the new dial is in flight.
            // A stale ticket can fail while this socket is still healthy.
            // Poll the same reader and writer until a replacement is ready.
            // Back off even when the passive ticket queue has closed.
            let next = async {
                loop {
                    let result = (self.repair)(slot).await;
                    if result.is_ok() || !self.passive { return result; }
                    sleep(Duration::from_millis(250)).await;
                }
            };
            tokio::pin!(next);
            let started = Instant::now();
            if let Some(socket) = current {
                let _attached = self.state.attach(slot, self.paths.as_ref());
                let (sink, source) = socket.split();
                tokio::select! {
                    result = &mut next, if self.passive => {
                        current = result.ok();
                        continue;
                    }
                    _ = write_path(sink, &self.state, slot, &self.codec, &self.quality) => {}
                    _ = read_path(source, &self.state, &self.tx, &self.codec, &self.quality) => {}
                }
            }
            if !self.passive {
                // An upgrade followed immediately by EOF is still a flapping
                // path. Reset its backoff only after a stable interval.
                if started.elapsed() >= HEARTBEAT { delay = 250; }
                sleep(Duration::from_millis(delay)).await;
            }
            current = next.await.ok();
            delay = (delay * 2).min(if current.is_some() { 2000 } else { 15000 });
        }
    }
}

pub struct Ready<S, E> {
    slots: [Option<Dial<S, E>>; 2],
    paired: bool,
    quic: Option<(Repair<Connection>, Dial<Connection, ()>)>,
}

/// Race all data handshakes after the authenticated control lease. Keep
/// pending futures alive: dropping one would burn its single-use ticket.
/// In particular, a failed or blocked WSS upgrade cannot strand good UDP.
pub async fn connect<S: Send + 'static, E: Send + 'static>(
    primary: Dial<S, E>, secondary: Option<Dial<S, E>>, quic: Option<Repair<Connection>>,
    limit: Duration,
) -> Result<Ready<S, E>, E> {
    let paired = secondary.is_some();
    let mut a = Some(primary);
    let mut b = secondary;
    let mut udp = quic.map(|dial| {
        let first = dial(QUIC);
        (dial, first)
    });
    let mut error = None;
    let mut udp_failed = false;
    let deadline = Instant::now() + limit;
    loop {
        let (slot, result) = tokio::select! {
            result = async { a.as_mut().unwrap().await }, if a.is_some() => (0, result),
            result = async { b.as_mut().unwrap().await }, if b.is_some() => (1, result),
            result = async { (&mut udp.as_mut().unwrap().1).await }, if udp.is_some() && !udp_failed => {
                if let Ok(conn) = result {
                    udp.as_mut().unwrap().1 = Box::pin(async move { Ok(conn) });
                    break;
                }
                // WSS may already be connected. Start retries in the lane
                // driver with backoff instead of failing the entire open.
                if a.is_none() && b.is_none() { return Err(error.unwrap()); }
                udp_failed = true;
                udp.as_mut().unwrap().1 = Box::pin(async { Err(()) });
                continue;
            }
            _ = tokio::time::sleep_until(deadline), if a.is_none() && b.is_none() => {
                return Err(error.unwrap());
            }
        };
        let target = if slot == 0 { &mut a } else { &mut b };
        match result {
            Ok(socket) => {
                *target = Some(Box::pin(async move { Ok(socket) }));
                break;
            }
            Err(err) => {
                *target = None;
                if a.is_none() && b.is_none() && (udp.is_none() || udp_failed) { return Err(err); }
                error = Some(err);
            }
        }
    }
    Ok(Ready { slots: [a,b], paired, quic: udp })
}

pub fn split<S, M, E, X>(
    ready: Ready<S, E>, passive: bool, repair: Repair<S>, codec: Codec<M>, quality: Quality,
    paths: Option<Arc<Paths>>,
) -> Transport<M>
where
    S: Sink<M, Error = X> + Stream<Item = Result<M, X>> + Unpin + Send + 'static,
    M: Send + Sync + 'static, E: Send + 'static, X: Send + 'static,
{
    let Ready { slots: [a, b], paired, quic } = ready;
    let (tx, rx) = mpsc::channel(32);
    let state = Arc::new(Shared::default());
    let data = codec.data;
    let binary = codec.binary;
    let local = tx.clone();
    let lane = Lane { state: state.clone(), tx, codec, repair, passive, quality, paths };
    let driver = async move {
        let watchdog = async {
            loop {
                let tick = Instant::now() + HEARTBEAT;
                let next = lane.state.journal.lock().unwrap().outage_deadline()
                    .map_or(tick, |deadline| deadline.min(tick));
                tokio::time::sleep_until(next).await;
                let resets = {
                    let mut journal = lane.state.journal.lock().unwrap();
                    if journal.outage_deadline().is_some_and(|end| end <= Instant::now()) { break; }
                    // Quinn validates liveness via its own keepalives/idle timer.
                    if journal.online(QUIC) { let _ = lane.tx.try_send((lane.codec.heartbeat)()); }
                    journal.expire()
                };
                lane.state.wake();
                for reset in resets {
                    if lane.tx.send(binary(reset)).await.is_err() { return; }
                }
            }
        };
        tokio::select! {
            _ = lane.run(0, a) => {}
            _ = lane.run(1, b), if paired => {}
            _ = async {
                if let Some((dial, first)) = quic { lane.run_quic(dial, first).await; }
                std::future::pending::<()>().await
            } => {}
            _ = watchdog => {}
        }
    };
    let sink = futures_util::sink::unfold((state, local), move |(state, local), msg: M| async move {
        if let Some(bytes) = data(&msg) {
            let reset = state.journal.lock().unwrap().queue(bytes)?;
            state.wake();
            if let Some(reset) = reset {
                local.send(binary(reset)).await.map_err(|_| invalid())?;
            }
        }
        Ok((state, local))
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|msg| (Ok(msg), rx))
    });
    (Box::pin(sink), Box::pin(stream), Box::pin(driver))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_log_has_independent_frame_and_byte_bounds() {
        let q = Quality::new(LinkTiming::Slow);
        for (size, count) in [(1, MAX_FRAMES), (MUX_MAX_WS_MESSAGE, MAX_BYTES / MUX_MAX_WS_MESSAGE)] {
            let mut window = Window::default();
            let frame = vec![7; size];
            for _ in 0..count { assert!(window.push(&frame)); }
            assert!(!window.push(&frame));
            assert!(window.acknowledge(count as u64 + 1, &q).is_err());
            assert_eq!(window.bytes, size * count);
            assert!(window.acknowledge(1, &q).unwrap());
            assert!(!window.acknowledge(1, &q).unwrap());
            assert!(window.push(&frame));
            assert!(window.acknowledge(count as u64 + 1, &q).unwrap());
            assert_eq!(window.bytes, 0);
            assert!(window.last_progress.is_none());
        }
    }

    #[test]
    fn malformed_envelopes_do_not_change_stream_position() {
        assert!(decode(&[]).is_err());
        assert!(decode(&encode(1, 1, 0, &[])).is_err());
        assert!(decode(&encode(1, 0, 1, &[0])).is_err());
        assert!(decode(&encode(1, 7, 4, &vec![0; MUX_MAX_WS_MESSAGE + 1])).is_err());
        assert_eq!(decode(&encode(1, 3, 4, &[7])).unwrap(), (1, 3, 4, &[7][..]));
    }

    #[test]
    fn adapt_quickly_but_require_sustained_recovery() {
        let q = Quality::new(LinkTiming::Normal);
        q.observe(Duration::from_secs(10));
        assert_eq!(q.current(), LinkTiming::Extreme);
        for _ in 0..7 { q.observe(Duration::from_millis(5)); }
        assert_eq!(q.current(), LinkTiming::Extreme);
        q.observe(Duration::from_millis(5));
        assert_eq!(q.current(), LinkTiming::Slow);
        for _ in 0..8 { q.observe(Duration::from_millis(5)); }
        assert_eq!(q.current(), LinkTiming::Normal);
    }

    #[tokio::test(start_paused = true)]
    async fn connect_fails_fast_when_quic_is_disabled() {
        let started = Instant::now();
        let primary: Dial<(), &'static str> = Box::pin(async { Err("ws_failed") });
        let secondary: Dial<(), &'static str> = Box::pin(async { Err("ws_failed_2") });
        let result = connect(primary, Some(secondary), None, Duration::from_secs(30)).await;
        assert!(matches!(result, Err("ws_failed" | "ws_failed_2")));
        assert_eq!(started.elapsed(), Duration::ZERO);
    }
}
