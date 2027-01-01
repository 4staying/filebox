//! Resumable mux v2. A lane has exactly one mux at each end, and one or
//! two replaceable WebSockets. Epoch, lane and slot are bound by a fresh
//! single-use ticket on the authenticated control connection. Sequence
//! numbers are per direction and cover ALL mux frames, including credit,
//! OPEN, FIN and RST. A repair never opens a new application connection.
use crate::{link::LinkTiming, tunnel_mux::MUX_MAX_WS_MESSAGE, tunnel_pair::{Dial, Reader, Ready, Writer}};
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
const HEADER: usize = 17;
pub const MAX_MESSAGE: usize = MUX_MAX_WS_MESSAGE + HEADER;
const MAX_BYTES: usize = 4 * 1024 * 1024;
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
    window: Mutex<Window>,
    changed: Notify,
}

fn invalid() -> io::Error { io::Error::new(io::ErrorKind::InvalidData, "invalid mux resume frame") }

fn encode(seq: u64, ack: u64, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER + body.len());
    out.push(2);
    out.extend_from_slice(&seq.to_be_bytes());
    out.extend_from_slice(&ack.to_be_bytes());
    out.extend_from_slice(body);
    out
}

fn decode(raw: &[u8]) -> io::Result<(u64, u64, &[u8])> {
    if !(HEADER..=MAX_MESSAGE).contains(&raw.len()) || raw[0] != 2 { return Err(invalid()); }
    let seq = u64::from_be_bytes(raw[1..9].try_into().unwrap());
    let ack = u64::from_be_bytes(raw[9..17].try_into().unwrap());
    if (seq == 0) != (raw.len() == HEADER) { return Err(invalid()); }
    Ok((seq, ack, &raw[HEADER..]))
}

// Each writer pulls independently from the same bounded log. A slow writer
// can advance over ACKed frames, never over a missing unacknowledged frame.
// No per-socket backlog or local path eviction on queue pressure.
async fn write_path<M, W: Sink<M> + Unpin>(
    mut sink: W, state: &Shared, codec: &Codec<M>, quality: &Quality,
) -> io::Result<()> {
    let mut cursor = 1;
    let mut sent_ack = 0;
    let mut last_send = Instant::now().checked_sub(HEARTBEAT).unwrap_or_else(Instant::now);
    loop {
        let changed = state.changed.notified();
        let (data, ack) = {
            let w = state.window.lock().unwrap();
            cursor = cursor.max(w.acked + 1);
            (w.outstanding.get((cursor - w.acked - 1) as usize).map(|(_, bytes)| bytes.clone()), w.delivered)
        };
        let next = last_send + if ack > sent_ack { Duration::from_millis(12) } else { HEARTBEAT };
        if data.is_none() && Instant::now() < next {
            tokio::select! { _ = changed => {}, _ = tokio::time::sleep_until(next) => {} }
            continue;
        }
        let frame = match data {
            Some(bytes) => {
                let seq = cursor;
                cursor += 1;
                encode(seq, ack, &bytes)
            }
            None => encode(0, ack, &[]),
        };
        timeout(quality.current().lane_write(), sink.send((codec.binary)(frame))).await?
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        sent_ack = ack;
        last_send = Instant::now();
    }
}

async fn read_path<M, R, E>(
    mut source: R, state: &Shared, tx: &mpsc::Sender<M>, codec: &Codec<M>, quality: &Quality,
) -> io::Result<()>
where R: Stream<Item = Result<M, E>> + Unpin {
    while let Some(Ok(message)) = timeout(quality.current().lane_idle(), source.next()).await? {
        if (codec.closed)(&message) { break; }
        let Some(raw) = (codec.data)(&message) else { continue; };
        let (seq, ack, body) = decode(raw)?;
        if state.window.lock().unwrap().acknowledge(ack, quality)? { state.changed.notify_waiters(); }
        if seq == 0 {
            // Only renew the mux receive deadline. Never echo ACKs as data.
            let _ = tx.try_send((codec.heartbeat)());
            continue;
        }
        // Reserve before advancing the ACK. No await between deduplication and
        // handoff, even if the socket is cancelled in the middle of replay.
        let permit = tx.reserve().await.map_err(|_| invalid())?;
        let mut w = state.window.lock().unwrap();
        if seq <= w.delivered { continue; }
        if seq != w.delivered + 1 { return Err(invalid()); }
        permit.send((codec.binary)(body.to_vec()));
        w.delivered = seq;
        drop(w);
        state.changed.notify_waiters();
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
                let _attached = self.paths.as_ref().map(Paths::attach);
                let (sink, source) = socket.split();
                tokio::select! {
                    result = &mut next, if self.passive => {
                        current = result.ok();
                        continue;
                    }
                    _ = write_path(sink, &self.state, &self.codec, &self.quality) => {}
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

pub fn split<S, M, E, X>(
    ready: Ready<S, E>, paired: bool, passive: bool, repair: Repair<S>, codec: Codec<M>, quality: Quality,
    paths: Option<Arc<Paths>>,
) -> Transport<M>
where
    S: Sink<M, Error = X> + Stream<Item = Result<M, X>> + Unpin + Send + 'static,
    M: Send + Sync + 'static, E: Send + 'static, X: Send + 'static,
{
    let [a, b] = ready.slots();
    let (tx, rx) = mpsc::channel(32);
    let state = Arc::new(Shared::default());
    let data = codec.data;
    let lane = Lane { state: state.clone(), tx, codec, repair, passive, quality, paths };
    let driver = async move {
        let watchdog = async {
            loop {
                sleep(HEARTBEAT).await;
                if lane.state.window.lock().unwrap().last_progress.is_some_and(|at| at.elapsed() >= RECOVERY) {
                    break;
                }
            }
        };
        tokio::select! {
            _ = lane.run(0, a) => {}
            _ = lane.run(1, b), if paired => {}
            _ = watchdog => {}
        }
    };
    let sink = futures_util::sink::unfold(state, move |state, msg: M| async move {
        if let Some(bytes) = data(&msg) {
            if bytes.is_empty() || bytes.len() > MUX_MAX_WS_MESSAGE { return Err(invalid()); }
            loop {
                let changed = state.changed.notified();
                if state.window.lock().unwrap().push(bytes) { break; }
                changed.await;
            }
            state.changed.notify_waiters();
        }
        Ok(state)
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
        assert!(decode(&encode(1, 0, &[])).is_err());
        assert!(decode(&encode(0, 1, &[0])).is_err());
        assert!(decode(&encode(7, 4, &vec![0; MUX_MAX_WS_MESSAGE + 1])).is_err());
        assert_eq!(decode(&encode(3, 4, &[7])).unwrap(), (3, 4, &[7][..]));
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
}
