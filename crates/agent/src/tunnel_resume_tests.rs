// Production WebSocket codec over lossless pipes, with independent one-way
// stalls. No explicit disconnect is injected in the crossed-pressure test.
use filebox_protocol::{tunnel_pair, tunnel_resume as resume, link::LinkTiming, tunnel_mux};
use futures_util::{SinkExt, StreamExt};
use std::{future::Future, io, pin::Pin, sync::Arc, task::{Context, Poll}, time::Duration};
use tokio::io::{duplex, AsyncRead, AsyncWrite, DuplexStream, ReadBuf};
use tokio::time::{sleep, timeout, Sleep};
use tokio_tungstenite::{WebSocketStream, tungstenite::{Message, protocol::Role}};

struct Gated {
    io: DuplexStream,
    gate: Pin<Box<Sleep>>,
    loss: Option<Loss>,
    cut: Option<tokio::sync::oneshot::Receiver<()>>,
}

impl AsyncRead for Gated {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        if let Some(cut) = &mut self.cut {
            if Pin::new(cut).poll(cx).is_ready() { return Poll::Ready(Ok(())); }
        }
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}
impl AsyncWrite for Gated {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        if let Some(delay) = self.loss.as_mut().and_then(|loss| loss.next_delay(buf.len())) {
            self.gate.as_mut().reset(tokio::time::Instant::now() + delay);
        }
        if self.gate.as_mut().poll(cx).is_pending() { return Poll::Pending; }
        let result = Pin::new(&mut self.io).poll_write(cx,buf);
        if result.is_ready() {
            if let Some(loss) = &mut self.loss { loss.pending = false; }
        }
        result
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

type Ws = WebSocketStream<Gated>;
async fn path(a: u64, b: u64) -> (Ws, Ws) {
    let (x,y) = duplex(65536);
    let socket = |io, role, ms| WebSocketStream::from_raw_socket(
        Gated { io, cut: None, loss: None, gate: Box::pin(sleep(Duration::from_millis(ms))) }, role, None);
    tokio::join!(socket(x, Role::Server, a), socket(y, Role::Client, b))
}

async fn endpoint(a: Ws, b: Ws, passive: bool, repair: resume::Repair<Ws>) -> resume::Transport<Message> {
    endpoint_with_quality(a, Some(b), passive, repair, resume::Quality::new(LinkTiming::Slow), None).await
}

async fn endpoint_with_quality(a: Ws, b: Option<Ws>, passive: bool, repair: resume::Repair<Ws>,
    quality: resume::Quality, paths: Option<Arc<resume::Paths>>) -> resume::Transport<Message> {
    endpoint_with_quic(a, b, passive, repair, quality, paths, None).await
}

async fn endpoint_with_quic(a: Ws, b: Option<Ws>, passive: bool, repair: resume::Repair<Ws>,
    quality: resume::Quality, paths: Option<Arc<resume::Paths>>,
    quic: Option<resume::Repair<quinn::Connection>>) -> resume::Transport<Message> {
    let dial = |ws| -> tunnel_pair::Dial<Ws,()> { Box::pin(async move { Ok(ws) }) };
    let ready = resume::connect(dial(a), b.map(dial), quic, quality.current().lane_open()).await.unwrap();
    let codec = resume::Codec {
        data: |m| if let Message::Binary(b) = m { Some(b.as_ref()) } else { None },
        binary: |b| Message::Binary(b.into()), heartbeat: || Message::Pong(Default::default()),
        closed: |m| matches!(m, Message::Close(_)),
    };
    resume::split(ready, passive, repair, codec, quality, paths)
}

fn frame(n: u64) -> Message {
    let mut payload = [0;1024];
    payload[..8].copy_from_slice(&n.to_be_bytes());
    Message::Binary(tunnel_mux::AdaptiveCompressor::new(false).encode_data(1, &payload).unwrap().into())
}

async fn receive(rx: &mut tunnel_pair::Reader<Message>) -> Message {
    loop {
        let msg = rx.next().await.unwrap().unwrap();
        if msg.is_binary() { return msg; }
    }
}

#[tokio::test(start_paused = true)]
async fn crossed_bursts_preserve_both_directions() {
    for [a,b,c,d] in [[0,0,0,0], [80,80,0,0], [80,0,0,80], [80,80,80,80]] {
        let (a1,b1) = path(a,b).await;
        let (a2,b2) = path(c,d).await;
        let repair: resume::Repair<_> = Arc::new(|_| Box::pin(std::future::pending()));
        let (mut tx, mut rx, driver) = endpoint(a1,a2,false,repair.clone()).await;
        let (mut peer, mut back, other) = endpoint(b1,b2,true,repair).await;
        let check = async {
            for n in 1..=128 {
                tx.send(frame(n)).await.unwrap();
                peer.send(frame(n)).await.unwrap();
            }
            for n in 1..=128 {
                assert_eq!(receive(&mut rx).await, frame(n));
                assert_eq!(receive(&mut back).await, frame(n));
            }
            sleep(Duration::from_millis(180)).await;
            tx.send(frame(129)).await.unwrap();
            peer.send(frame(129)).await.unwrap();
            assert_eq!(receive(&mut rx).await, frame(129));
            assert_eq!(receive(&mut back).await, frame(129));
        };
        tokio::select! {
            _ = driver => panic!("driver stopped"),
            _ = other => panic!("peer stopped"),
            result = timeout(Duration::from_secs(2), check) => result.unwrap(),
        }
    }
}

#[tokio::test(start_paused = true)]
async fn both_paths_lost_after_delivery_before_ack_replay_once_in_order() {
    let (a1,b1) = path(0,0).await;
    let (a2,b2) = path(0,0).await;
    let (next, mut remote) = tokio::sync::mpsc::channel(2);
    let repair: resume::Repair<_> = Arc::new(move |_| {
        let next = next.clone();
        Box::pin(async move {
            let (x,y) = path(0,0).await;
            next.send(y).await.unwrap();
            Ok(x)
        })
    });
    let (mut tx, mut rx, driver) = endpoint(a1,a2,false,repair).await;
    // Raw peer deliberately withholds ACK after first acceptance.
    let check = async {
        let mut b1 = b1;
        let mut b2 = b2;
        let raw = |n: u64, ack: u64, msg: Message| {
            let mut data = vec![3];
            data.extend_from_slice(&1u32.to_be_bytes());
            data.extend_from_slice(&n.to_be_bytes());
            data.extend_from_slice(&ack.to_be_bytes());
            data.extend_from_slice(&msg.into_data());
            Message::Binary(data.into())
        };
        tx.send(frame(11)).await.unwrap();
        while b1.next().await.unwrap().unwrap().len() == resume::HEADER {}
        b1.send(raw(1,0,frame(21))).await.unwrap();
        assert_eq!(receive(&mut rx).await, frame(21));
        b2.send(raw(1,0,frame(21))).await.unwrap();
        drop((b1,b2));
        tx.send(frame(12)).await.unwrap();
        let mut repaired = remote.recv().await.unwrap();
        let mut spare = remote.recv().await.unwrap();
        for ws in [&mut repaired, &mut spare] {
            for n in 1..=2 {
                loop {
                    let msg = ws.next().await.unwrap().unwrap();
                    if msg.len() == resume::HEADER { continue; }
                    assert_eq!(msg, raw(n,1,frame(10+n)));
                    break;
                }
            }
        }
        repaired.send(raw(1,0,frame(21))).await.unwrap();
        spare.send(raw(2,2,frame(22))).await.unwrap();
        assert_eq!(receive(&mut rx).await, frame(22));
        repaired.send(raw(3,2,frame(22))).await.unwrap();
        assert_eq!(receive(&mut rx).await, frame(22));
    };
    tokio::select! {
        _ = driver => panic!("driver stopped"),
        outcome = timeout(Duration::from_secs(5), check) => outcome.unwrap(),
    }
}

// Deterministic virtual time over memory pipes. No kernel network traffic.
struct Loss {
    seed: u64,
    rtt_ms: u64,
    pending: bool,
    counts: Arc<[std::sync::atomic::AtomicUsize; 2]>,
}
impl Loss {
    fn next_delay(&mut self, len: usize) -> Option<Duration> {
        use std::sync::atomic::Ordering::Relaxed;
        if self.pending { return None; }
        self.pending = true;
        // Independent loss on 1,400-byte segments. A write is available
        // in order only after its slowest segment has finished retrying.
        // This models stalls, not a TCP congestion controller or a link rate.
        let mut delay = self.rtt_ms / 2;
        for _ in 0..len.div_ceil(1400) {
            let mut ms = self.rtt_ms / 2;
            loop {
                self.seed ^= self.seed << 13;
                self.seed ^= self.seed >> 7;
                self.seed ^= self.seed << 17;
                self.counts[0].fetch_add(1, Relaxed);
                if self.seed % 3 != 0 { break; }
                self.counts[1].fetch_add(1, Relaxed);
                ms += self.rtt_ms;
            }
            delay = delay.max(ms);
        }
        Some(Duration::from_millis(delay))
    }
}

#[tokio::test(start_paused = true)]
async fn virtual_day_of_two_second_rtt_with_one_third_write_retries() {
    use std::sync::atomic::Ordering::Relaxed;
    let (mut a1,mut b1) = path(0,0).await;
    let (mut a2,mut b2) = path(0,0).await;
    let counts = Arc::new([std::sync::atomic::AtomicUsize::new(0), std::sync::atomic::AtomicUsize::new(0)]);
    for (n, socket) in [&mut a1, &mut b1, &mut a2, &mut b2].into_iter().enumerate() {
        socket.get_mut().loss = Some(Loss { seed: 4817 + n as u64, rtt_ms: 2000, pending: false, counts: counts.clone() });
    }
    let repair: resume::Repair<_> = Arc::new(|_| Box::pin(std::future::pending()));
    let (mut tx, mut rx, driver) = endpoint(a1,a2,false,repair.clone()).await;
    let (mut peer, mut back, other) = endpoint(b1,b2,true,repair).await;
    let start = tokio::time::Instant::now();
    let check = async {
        let mut n = 0;
        while start.elapsed() < Duration::from_secs(86400) {
            n += 1;
            tx.send(frame(n)).await.unwrap();
            assert_eq!(receive(&mut back).await, frame(n));
            peer.send(frame(n)).await.unwrap();
            assert_eq!(receive(&mut rx).await, frame(n));
            sleep(Duration::from_secs(6)).await;
        }
        let (attempts, losses) = (counts[0].load(Relaxed), counts[1].load(Relaxed));
        assert!((0.32..0.35).contains(&(losses as f64 / attempts as f64)));
        assert!(n > 5000);
        eprintln!("virtual day {:?}, {n} exact echoes, {losses}/{attempts} failed attempts", start.elapsed());
    };
    tokio::select! {
        _ = driver => panic!("driver stopped"),
        _ = other => panic!("peer stopped"),
        result = timeout(Duration::from_secs(86500), check) => result.unwrap(),
    }
}

#[tokio::test(start_paused = true)]
async fn hundred_alternating_repairs_and_a_full_outage_keep_the_original_mux() {
    use tokio::sync::{mpsc, oneshot, Mutex};
    fn armed(ws: &mut Ws) -> oneshot::Sender<()> {
        let (tx,rx) = oneshot::channel();
        ws.get_mut().cut = Some(rx);
        tx
    }
    let (mut a1,b1) = path(0,0).await;
    let (mut a2,b2) = path(0,0).await;
    let mut cuts = [armed(&mut a1), armed(&mut a2)];
    let (issued, mut replacements) = mpsc::channel(2);
    let (a,ax) = mpsc::channel(1);
    let (b,bx) = mpsc::channel(1);
    let signals = [a,b];
    let slots = [ax,bx].map(|rx| Arc::new(Mutex::new(rx)));
    let hub: resume::Repair<_> = Arc::new(move |slot| {
        let sender = signals[slot].clone();
        let issued = issued.clone();
        Box::pin(async move {
            let (mut x,y) = path(1000,1000).await;
            sender.send(y).await.unwrap();
            issued.send((slot, armed(&mut x))).await.unwrap();
            Ok(x)
        })
    });
    let agent: resume::Repair<_> = Arc::new(move |slot| {
        let rx = slots[slot].clone();
        Box::pin(async move { rx.lock().await.recv().await.ok_or(()) })
    });
    let (mut tx, mut rx, driver) = endpoint(a1,a2,false,hub).await;
    let (mut peer, mut back, other) = endpoint(b1,b2,true,agent).await;
    let check = async {
        for n in 0..=100 {
            let count = if n == 100 { 2 } else { 1 };
            for k in 0..count {
                let slot = (n+k) % 2;
                let cut = std::mem::replace(&mut cuts[slot], oneshot::channel().0);
                cut.send(()).unwrap();
            }
            tx.send(frame(n as u64)).await.unwrap();
            for _ in 0..count {
                let (slot, cut) = replacements.recv().await.unwrap();
                cuts[slot] = cut;
            }
            assert_eq!(receive(&mut back).await, frame(n as u64));
            peer.send(frame(n as u64)).await.unwrap();
            assert_eq!(receive(&mut rx).await, frame(n as u64));
        }
    };
    tokio::select! {
        _ = driver => panic!("driver stopped"),
        _ = other => panic!("peer stopped"),
        result = timeout(Duration::from_secs(500), check) => result.unwrap(),
    }
}

#[tokio::test(start_paused = true)]
async fn four_minute_data_outage_replays_the_queue_and_restores_bidirectional_progress() {
    use tokio::sync::{mpsc, Mutex};
    let (mut a1,b1) = path(0,0).await;
    let (mut a2,b2) = path(0,0).await;
    let mut cuts = Vec::new();
    for ws in [&mut a1, &mut a2] {
        let (tx, rx) = tokio::sync::oneshot::channel();
        ws.get_mut().cut = Some(rx);
        cuts.push(tx);
    }
    let (x,rx) = mpsc::channel(1);
    let (y,ry) = mpsc::channel(1);
    let signals = [x,y];
    let slots = [rx,ry].map(|rx| Arc::new(Mutex::new(rx)));
    let hub: resume::Repair<_> = Arc::new(move |slot| {
        let signal = signals[slot].clone();
        Box::pin(async move {
            sleep(Duration::from_secs(240)).await;
            let (a,b) = path(5000,5000).await;
            signal.send(b).await.unwrap();
            Ok(a)
        })
    });
    let agent: resume::Repair<_> = Arc::new(move |slot| {
        let slot = slots[slot].clone();
        Box::pin(async move { slot.lock().await.recv().await.ok_or(()) })
    });
    let paths = resume::Paths::new(Arc::new(tokio::sync::Notify::new()));
    let (mut tx, mut rx, driver) = endpoint_with_quality(a1,Some(a2),false,hub,
        resume::Quality::new(LinkTiming::Slow),Some(paths.clone())).await;
    let (mut peer, mut back, other) = endpoint(b1,b2,true,agent).await;
    let start = tokio::time::Instant::now();
    let check = async {
        tx.send(frame(0)).await.unwrap();
        assert_eq!(receive(&mut back).await, frame(0));
        // Only the data sockets disappear. The control lease remains valid.
        for cut in cuts { cut.send(()).unwrap(); }
        sleep(Duration::from_secs(1)).await;
        assert!(!paths.available());
        for n in 1..=128 {
            tx.send(frame(n)).await.unwrap();
            peer.send(frame(128+n)).await.unwrap();
        }
        for n in 1..=128 {
            assert_eq!(receive(&mut back).await, frame(n));
            assert_eq!(receive(&mut rx).await, frame(128+n));
        }
        assert!(start.elapsed() >= Duration::from_secs(240));
        assert!(paths.available());
        tx.send(frame(257)).await.unwrap();
        assert_eq!(receive(&mut back).await, frame(257));
    };
    tokio::select! {
        _ = driver => panic!("driver stopped"),
        _ = other => panic!("peer stopped"),
        result = timeout(resume::RECOVERY, check) => result.unwrap(),
    }
}

#[tokio::test(start_paused = true)]
async fn lost_paths_with_unacked_data_cannot_wait_forever() {
    let (a1,b1) = path(0,0).await;
    let (a2,b2) = path(0,0).await;
    drop((b1,b2));
    let repair: resume::Repair<_> = Arc::new(|_| Box::pin(std::future::pending()));
    let (mut tx, _rx, driver) = endpoint(a1,a2,false,repair).await;
    let start = tokio::time::Instant::now();
    tx.send(frame(1)).await.unwrap();
    timeout(resume::RECOVERY + Duration::from_secs(13), driver).await.unwrap();
    assert!(start.elapsed() >= resume::RECOVERY);
}

// Exercise the production mux, including admission, local service workers,
// flow control, compression and reset handling. There are no OS sockets.
#[path = "tunnel_memory_tests.rs"]
mod memory;

#[tokio::test(start_paused = true)]
async fn failed_repair_tickets_never_displace_working_paths_or_spin() {
    use std::sync::atomic::{AtomicUsize,Ordering::Relaxed};
    let (a1,b1) = path(0,0).await;
    let (a2,b2) = path(0,0).await;
    let failures = Arc::new(AtomicUsize::new(0));
    let count = failures.clone();
    let rejected: resume::Repair<Ws> = Arc::new(move |_| {
        count.fetch_add(1,Relaxed);
        Box::pin(async { Err(()) })
    });
    let idle: resume::Repair<Ws> = Arc::new(|_| Box::pin(std::future::pending()));
    let (mut tx,mut rx,driver) = endpoint(a1,a2,false,idle).await;
    let (mut peer,mut back,other) = endpoint(b1,b2,true,rejected).await;
    let check = async {
        sleep(Duration::from_secs(2)).await;
        assert!((2..=18).contains(&failures.load(Relaxed)));
        tx.send(frame(1)).await.unwrap();
        assert_eq!(receive(&mut back).await,frame(1));
        peer.send(frame(2)).await.unwrap();
        assert_eq!(receive(&mut rx).await,frame(2));
    };
    tokio::select! {
        _ = driver => panic!("driver stopped"),
        _ = other => panic!("peer stopped"),
        result = timeout(Duration::from_secs(4),check) => result.unwrap(),
    }
}

#[tokio::test(start_paused = true)]
async fn repeated_immediate_eof_backs_off_without_blocking_the_live_copy() {
    use std::sync::atomic::{AtomicUsize,Ordering::Relaxed};
    let (a1,mut b1) = path(0,0).await;
    let (a2,b2) = path(0,0).await;
    let (cut,closed) = tokio::sync::oneshot::channel();
    b1.get_mut().cut = Some(closed);
    cut.send(()).unwrap();
    let attempts = Arc::new(AtomicUsize::new(0));
    let count = attempts.clone();
    let repair: resume::Repair<Ws> = Arc::new(move |slot| {
        assert_eq!(slot,0);
        count.fetch_add(1,Relaxed);
        Box::pin(async { Ok(path(0,0).await.0) })
    });
    let idle: resume::Repair<Ws> = Arc::new(|_| Box::pin(std::future::pending()));
    let (mut tx,_rx,driver) = endpoint(a1,a2,false,repair).await;
    let (_peer,mut back,other) = endpoint(b1,b2,true,idle).await;
    let check = async {
        for n in 0..12 {
            tx.send(frame(n)).await.unwrap();
            assert_eq!(receive(&mut back).await, frame(n));
            sleep(Duration::from_secs(1)).await;
        }
        assert_eq!(attempts.load(Relaxed),8);
    };
    tokio::select! {
        _ = driver => panic!("driver stopped"),
        _ = other => panic!("peer stopped"),
        result = timeout(Duration::from_secs(15),check) => result.unwrap(),
    }
}
