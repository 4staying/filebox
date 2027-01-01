use super::*;
use super::super::{serve_mux, ForwardPolicy, TrustedPorts};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot, watch, Mutex, Semaphore};
use tunnel_mux::{MuxKind, RST_BUSY, RST_FLOW_CONTROL, RST_NOT_ALLOWED};

const PORT: u16 = 9012;
struct Fixture {
    tx: tunnel_pair::Writer<Message>,
    rx: tunnel_pair::Reader<Message>,
    local: mpsc::Receiver<DuplexStream>,
    permits: Arc<Semaphore>,
    lease: watch::Sender<Option<tokio::time::Instant>>,
    policy: ForwardPolicy,
    cuts: Vec<oneshot::Sender<()>>,
    repairs: Arc<AtomicUsize>,
    replacement_cuts: Arc<std::sync::Mutex<[Option<oneshot::Sender<()>>; 2]>>,
    counts: Arc<[AtomicUsize; 2]>,
    _workers: tokio::task::JoinSet<()>,
}

async fn fixture(rtt_ms: u64, local_delay: Duration, paired: bool) -> Fixture {
    mixed_fixture(rtt_ms, local_delay, paired, [None, None], 20).await
}

async fn mixed_fixture(rtt_ms: u64, local_delay: Duration, paired: bool,
    [hub_quic, agent_quic]: [Option<resume::Repair<quinn::Connection>>; 2], repair_secs: u64) -> Fixture {
    let counts = Arc::new([AtomicUsize::new(0), AtomicUsize::new(0)]);
    let (mut a1,mut b1) = path(0,0).await;
    let (mut a2,mut b2) = path(0,0).await;
    let mut cuts = Vec::new();
    for ws in [&mut a1,&mut a2] {
        let (tx,rx) = oneshot::channel();
        ws.get_mut().cut = Some(rx);
        cuts.push(tx);
    }
    if rtt_ms > 0 {
        for (n,ws) in [&mut a1,&mut b1,&mut a2,&mut b2].into_iter().enumerate() {
            ws.get_mut().loss = Some(Loss { seed: 81351 + n as u64, rtt_ms, pending: false,
                counts: counts.clone() });
        }
    }
    let (x,rx) = mpsc::channel(1);
    let (y,ry) = mpsc::channel(1);
    let signals = [x,y];
    let slots = [rx,ry].map(|rx| Arc::new(Mutex::new(rx)));
    let repairs = Arc::new(AtomicUsize::new(0));
    let meter = repairs.clone();
    let replacement_cuts = Arc::new(std::sync::Mutex::new([None, None]));
    let handles = replacement_cuts.clone();
    let hub: resume::Repair<_> = Arc::new(move |slot| {
        let signal = signals[slot].clone();
        let meter = meter.clone();
        let handles = handles.clone();
        Box::pin(async move {
            sleep(Duration::from_secs(repair_secs)).await;
            let (mut a,b) = path(1000,1000).await;
            let (cut, signal_cut) = oneshot::channel();
            a.get_mut().cut = Some(signal_cut);
            handles.lock().unwrap()[slot] = Some(cut);
            signal.send(b).await.map_err(|_| ())?;
            meter.fetch_add(1, Relaxed);
            Ok(a)
        })
    });
    let agent: resume::Repair<_> = Arc::new(move |slot| {
        let slot = slots[slot].clone();
        Box::pin(async move { slot.lock().await.recv().await.ok_or(()) })
    });
    let timing = LinkTiming::from_round_trip(Duration::from_millis(rtt_ms));
    let (tx,rx,driver) = endpoint_with_quic(a1,paired.then_some(a2),false,hub,resume::Quality::new(timing),None,hub_quic).await;
    let quality = resume::Quality::new(timing);
    let transport = endpoint_with_quic(b1,paired.then_some(b2),true,agent,quality.clone(),None,agent_quic).await;
    let (accept,local) = mpsc::channel(4);
    let policy = ForwardPolicy {
        enabled: true,
        trusted_ports: TrustedPorts::Ranges(vec![(PORT,PORT+1)]),
        allowed_ports: [PORT,PORT+1].into_iter().collect(),
    };
    let permits = Arc::new(Semaphore::new(2));
    let (lease,status) = watch::channel(None);
    let run = serve_mux(transport, true, policy.clone(), permits.clone(),
        Arc::new(crate::connection::SessionBandwidth::new()), quality, Some(status), move |port| {
            assert!([PORT,PORT+1].contains(&port));
            let accept = accept.clone();
            async move {
                let (a,b) = duplex(32768);
                accept.send(b).await.unwrap();
                sleep(local_delay).await;
                Ok(tokio::io::split(a))
            }
        });
    let mut workers = tokio::task::JoinSet::new();
    workers.spawn(driver);
    workers.spawn(async move { run.await.unwrap(); });
    Fixture { tx, rx, local, policy, permits, lease, cuts, repairs, replacement_cuts, counts, _workers: workers }
}

impl Fixture {
    async fn send(&mut self, bytes: Vec<u8>) {
        self.tx.send(Message::Binary(bytes.into())).await.unwrap();
    }
    async fn next(&mut self) -> (u32,MuxKind,Vec<u8>) {
        let msg = receive(&mut self.rx).await.into_data();
        let (h,p) = tunnel_mux::decode_header(&msg, true).unwrap();
        let bytes = if h.is_compressed() { tunnel_mux::decompress_data(p).unwrap() } else { p.to_vec() };
        (h.stream_id,h.kind,bytes)
    }
    async fn open(&mut self, id: u32) -> DuplexStream {
        self.send(tunnel_mux::encode_open(id, PORT)).await;
        self.local.recv().await.unwrap()
    }
    async fn wait_idle(&self) {
        while self.permits.available_permits() < 2 { sleep(Duration::from_millis(20)).await; }
    }
}

#[tokio::test(start_paused = true)]
async fn simultaneous_cut_preserves_one_post_while_control_and_a_sibling_are_blocked() {
    timeout(Duration::from_secs(100), async {
        let mut f = fixture(0, Duration::ZERO, true).await;
        let mut app = f.open(1).await;
        let _blocked = f.open(2).await;
        let mut encoder = tunnel_mux::AdaptiveCompressor::new(false);
        for _ in 0..6 {
            f.send(encoder.encode_data(2, &[7;16384]).unwrap()).await;
        }
        let request = b"POST /generate HTTP/1.1\r\nHost: localhost\r\nContent-Length: 3\r\n\r\nabc";
        f.send(encoder.encode_data(1,request).unwrap()).await;
        let mut got = vec![0;request.len()];
        app.read_exact(&mut got).await.unwrap();
        assert_eq!(got,request);
        // Lose both copies before the next cumulative ACK. The application has
        // already committed this POST. It must see neither a new dial nor bytes.
        for cut in f.cuts.drain(..) { cut.send(()).unwrap(); }
        f.lease.send_replace(Some(tokio::time::Instant::now() + resume::CONTROL_GRACE));
        f.send(tunnel_mux::encode_fin(1)).await;
        f.send(tunnel_mux::encode_open(3,PORT)).await;
        let prefix = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: first\n\n";
        app.write_all(prefix).await.unwrap();
        let mut extra = Vec::new();
        app.read_to_end(&mut extra).await.unwrap();
        assert!(extra.is_empty());
        let mut batch = vec![f.next().await,f.next().await];
        batch.sort_by_key(|event| event.0);
        assert_eq!(batch[0],(1,MuxKind::Data,prefix.to_vec()));
        assert_eq!(batch[1],(3,MuxKind::Rst,vec![RST_BUSY]));
        assert_eq!(f.repairs.load(Relaxed),2);
        f.lease.send_replace(None);
        f.send(tunnel_mux::encode_window_update(2,u32::MAX)).await;
        assert_eq!(f.next().await,(2,MuxKind::Rst,vec![RST_FLOW_CONTROL]));
        sleep(Duration::from_secs(47)).await;
        app.write_all(b"data: end\n\n").await.unwrap();
        app.shutdown().await.unwrap();
        assert_eq!(f.next().await,(1,MuxKind::Data,b"data: end\n\n".to_vec()));
        assert_eq!(f.next().await,(1,MuxKind::Fin,vec![]));
        f.wait_idle().await;
        assert!(f.local.try_recv().is_err());
    }).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn revocation_or_reset_during_dial_does_not_leak_a_request_or_permit() {
    timeout(Duration::from_secs(12), async {
        let mut f = fixture(0,Duration::from_secs(3),true).await;
        for id in [1,2] {
            let mut app = f.open(id).await;
            f.send(tunnel_mux::AdaptiveCompressor::new(false).encode_data(id,b"blocked").unwrap()).await;
            if id == 1 {
                f.send(tunnel_mux::encode_rst(id,0)).await;
            } else {
                f.policy.allowed_ports.replace(Default::default());
                assert_eq!(f.next().await,(id,MuxKind::Rst,vec![RST_NOT_ALLOWED]));
            }
            assert_eq!(app.read(&mut [0;8]).await.unwrap(),0);
            f.wait_idle().await;
        }
    }).await.unwrap();
}

// Drive both application ends concurrently. The foreground stream must
// deliver while the bulk sender is still waiting for credit from its peer.
async fn receive_response(f: &mut Fixture, expected: &[u8]) {
    let mut offset = 0;
    let mut credit = 0;
    loop {
        let msg = receive(&mut f.rx).await.into_data();
        let (h,p) = tunnel_mux::decode_header(&msg,true).unwrap();
        assert_eq!(h.stream_id, 1);
        if h.kind == MuxKind::Fin { break; }
        assert_eq!(h.kind,MuxKind::Data);
        let chunk = if h.is_compressed() { tunnel_mux::decompress_data(p).unwrap() } else { p.to_vec() };
        assert!(expected[offset..].starts_with(&chunk), "stream diverged at {offset}");
        offset += chunk.len();
        credit += p.len();
        if credit >= 256 * 1024 {
            f.send(tunnel_mux::encode_window_update(1,credit as u32)).await;
            credit = 0;
        }
    }
    assert_eq!(offset,expected.len());
}

#[tokio::test(start_paused = true)]
async fn segmented_loss_preserves_events_during_an_eight_mib_transfer() {
    let mut seed = 0x34958fd3u32;
    let data: Vec<_> = (0..8 * 1024 * 1024).map(|_| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed as u8
    }).collect();
    let events: Vec<_> = (0..15).map(|n| format!("id: {n}\ndata: {n}\n\n")).collect();
    for rtt in [2000,10000] {
        timeout(Duration::from_secs(86400), async {
            let mut bulk = fixture(rtt,Duration::ZERO,false).await;
            let mut live = fixture(rtt,Duration::ZERO,true).await;
            let start = tokio::time::Instant::now();
            let download = async {
                let mut file = bulk.open(1).await;
                bulk.send(tunnel_mux::encode_fin(1)).await;
                let send = async {
                    file.write_all(&data).await.unwrap();
                    file.shutdown().await.unwrap();
                };
                tokio::join!(send, receive_response(&mut bulk,&data));
                start.elapsed()
            };
            let stream = async {
                let mut app = live.open(1).await;
                live.send(tunnel_mux::encode_fin(1)).await;
                let send = async {
                    for (n,event) in events.iter().enumerate() {
                        if n > 0 { sleep(Duration::from_millis(if n==7 { 47000 } else { 900 })).await; }
                        app.write_all(event.as_bytes()).await.unwrap();
                    }
                    app.shutdown().await.unwrap();
                };
                let expected = events.concat();
                tokio::join!(send, receive_response(&mut live,expected.as_bytes()));
                start.elapsed()
            };
            let (file_time,events_time) = tokio::join!(download,stream);
            assert!(events_time < file_time);
            let mut attempts = 0;
            let mut lost = 0;
            for f in [&bulk,&live] {
                assert_eq!(f.repairs.load(Relaxed),0, "a path unexpectedly lost its lease");
                attempts += f.counts[0].load(Relaxed);
                lost += f.counts[1].load(Relaxed);
                f.wait_idle().await;
            }
            assert!((0.31..0.36).contains(&(lost as f64 / attempts as f64)));
            eprintln!("memory RTT {rtt}ms, {lost}/{attempts} segment retries, 15 events and {} bytes verified",data.len());
        }).await.unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn reset_churn_does_not_grow_the_ready_rings() {
    let (q,_rx) = super::super::LaneOutbound::new();
    let cancelled = std::sync::atomic::AtomicBool::new(false);
    for id in 1..=10000 {
        assert!(q.enqueue_stream_item(id, frame(1), 1024, id%2==0, &cancelled).await);
        q.discard(id);
    }
    let state = q.fair.lock().unwrap();
    assert!(state.queues.is_empty() && state.enqueued.is_empty());
    assert!(state.interactive_ring.is_empty() && state.bulk_ring.is_empty());
}

#[path = "tunnel_quic_tests.rs"]
mod quic;

#[tokio::test(start_paused = true)]
async fn revoking_a_live_port_cancels_its_worker_even_if_readded_before_the_next_poll() {
    timeout(Duration::from_secs(5), async {
        let mut f = fixture(0, Duration::ZERO, true).await;
        let mut a = f.open(1).await;
        f.send(tunnel_mux::encode_open(2, PORT+1)).await;
        let mut b = f.local.recv().await.unwrap();
        f.policy.allowed_ports.replace([PORT+1].into_iter().collect());
        f.policy.allowed_ports.replace([PORT, PORT+1].into_iter().collect());
        assert_eq!(a.read(&mut [0]).await.unwrap(), 0);
        assert_eq!(f.next().await, (1, MuxKind::Rst, vec![RST_NOT_ALLOWED]));
        assert_eq!(f.permits.available_permits(),1);
        b.write_all(b"unchanged").await.unwrap();
        assert_eq!(f.next().await, (2,MuxKind::Data,b"unchanged".to_vec()));
        let mut fresh = f.open(3).await;
        fresh.write_all(b"new").await.unwrap();
        assert_eq!(f.next().await, (3, MuxKind::Data, b"new".to_vec()));
    }).await.unwrap();
}
