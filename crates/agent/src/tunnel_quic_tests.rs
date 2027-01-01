//! Quinn's full TLS, loss recovery and congestion control over memory-only
//! datagrams. Even address validation and the ticket exchange run in memory.
use super::*;
use filebox_protocol::{forward_quic, message::QuicOffer};
use quinn::{AsyncTimer, AsyncUdpSocket, Connection, Endpoint, Runtime, UdpPoller,
    udp::{RecvMeta, Transmit}};
use std::{net::SocketAddr, sync::atomic::AtomicBool};
use tokio::time::Instant;
use uuid::Uuid;

#[derive(Debug)]
struct MemoryRuntime;

impl Runtime for MemoryRuntime {
    fn now(&self) -> std::time::Instant { Instant::now().into_std() }
    fn new_timer(&self, when: std::time::Instant) -> Pin<Box<dyn AsyncTimer>> {
        quinn::TokioRuntime.new_timer(when)
    }
    fn spawn(&self, task: Pin<Box<dyn Future<Output = ()> + Send>>) {
        tokio::spawn(task);
    }
    fn wrap_udp_socket(&self, _: std::net::UdpSocket) -> io::Result<Arc<dyn AsyncUdpSocket>> {
        panic!("no kernel sockets in transport tests")
    }
}

#[derive(Default, Debug)]
struct Network {
    rtt: AtomicUsize,
    loss: AtomicBool,
    pattern: u32,
    offline: AtomicBool,
    total: AtomicUsize,
    dropped: AtomicUsize,
}

#[derive(Debug)]
struct Wire {
    local: SocketAddr,
    peer: SocketAddr,
    sender: mpsc::Sender<Vec<u8>>,
    receiver: std::sync::Mutex<mpsc::Receiver<Vec<u8>>>,
    net: Arc<Network>,
    seed: AtomicUsize,
}

#[derive(Debug)]
struct Writable;
impl UdpPoller for Writable {
    fn poll_writable(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}
impl AsyncUdpSocket for Wire {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> { Box::pin(Writable) }
    fn local_addr(&self) -> io::Result<SocketAddr> { Ok(self.local) }
    fn try_send(&self, packet: &Transmit<'_>) -> io::Result<()> {
        assert_eq!(packet.destination, self.peer);
        if self.net.offline.load(Relaxed) { return Ok(()); }
        let mut seed = self.seed.load(Relaxed) as u32;
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        self.seed.store(seed as usize, Relaxed);
        if self.net.loss.load(Relaxed) {
            self.net.total.fetch_add(1, Relaxed);
            if seed < u32::MAX / 3 {
                self.net.dropped.fetch_add(1, Relaxed);
                return Ok(());
            }
        }
        let mut delay = self.net.rtt.load(Relaxed) as u64 / 2;
        // Jitter in either direction can reorder complete UDP datagrams.
        // Keep the fixed-delay reference run for comparison.
        if self.net.pattern != 0 && self.net.loss.load(Relaxed) {
            delay = delay * (80 + (seed as u64 % 41)) / 100;
        }
        let tx = self.sender.clone();
        let data = packet.contents.to_vec();
        let net = self.net.clone();
        tokio::spawn(async move {
            sleep(Duration::from_millis(delay)).await;
            if !net.offline.load(Relaxed) { let _ = tx.try_send(data); }
        });
        Ok(())
    }
    fn poll_recv(&self, cx: &mut Context<'_>, bufs: &mut [io::IoSliceMut<'_>], meta: &mut [RecvMeta])
        -> Poll<io::Result<usize>> {
        let Poll::Ready(Some(bytes)) = self.receiver.lock().unwrap().poll_recv(cx) else {
            return Poll::Pending;
        };
        bufs[0][..bytes.len()].copy_from_slice(&bytes);
        meta[0] = RecvMeta { addr: self.peer, len: bytes.len(), stride: bytes.len(), ..Default::default() };
        Poll::Ready(Ok(1))
    }
}

fn endpoints(net: Arc<Network>) -> (Endpoint, Endpoint, QuicOffer) {
    let (config, cert_der) = forward_quic::identity().unwrap();
    // Only metadata for Quinn. No DNS, UDP socket, bind or kernel routing.
    let a = SocketAddr::from(([192,0,2,1],443));
    let b = SocketAddr::from(([192,0,2,2],3000));
    let (tx_a, rx_a) = mpsc::channel(4096);
    let (tx_b, rx_b) = mpsc::channel(4096);
    let endpoint = |local, peer, sender, receiver, server, seed| {
        let wire = Wire { local, peer, sender, receiver: std::sync::Mutex::new(receiver),
            net: net.clone(), seed: AtomicUsize::new(seed ^ net.pattern as usize) };
        Endpoint::new_with_abstract_socket(Default::default(),server,Arc::new(wire),Arc::new(MemoryRuntime)).unwrap()
    };
    (endpoint(a,b,tx_b,rx_a,Some(config),4817), endpoint(b,a,tx_a,rx_b,None,7421),
        QuicOffer { cert_der, port: 443, ticket: Uuid::new_v4() })
}

async fn pair(net: Arc<Network>) -> (Connection, Connection) {
    let (server, client, offer) = endpoints(net);
    let hub = async {
        let incoming = server.accept().await.unwrap();
        assert!(!incoming.remote_address_validated());
        incoming.retry().unwrap();
        // Before a Retry reaches the Agent several Initial retransmissions
        // can already be in flight on a high RTT route.
        let conn = loop {
            let incoming = server.accept().await.unwrap();
            if incoming.remote_address_validated() { break incoming.await.unwrap(); }
            incoming.retry().unwrap();
        };
        forward_quic::authenticate(&conn, |t| (t == offer.ticket).then_some(())).await.unwrap();
        conn
    };
    let agent = forward_quic::connect(&client, server.local_addr().unwrap(), &offer);
    let (hub, agent) = tokio::join!(hub,agent);
    (hub, agent.unwrap())
}

fn offers() -> (mpsc::Sender<Connection>, Option<resume::Repair<Connection>>) {
    let (tx,rx) = mpsc::channel(1);
    let rx = Arc::new(Mutex::new(rx));
    (tx, Some(Arc::new(move |_| {
        let rx = rx.clone();
        Box::pin(async move { rx.lock().await.recv().await.ok_or(()) })
    })))
}

#[tokio::test(start_paused = true)]
async fn bad_pin_and_invalid_ticket_are_rejected_before_forwarding() {
    for wrong_pin in [true,false] {
        let (server,client,mut offer) = endpoints(Default::default());
        if wrong_pin { offer.cert_der = forward_quic::identity().unwrap().1; }
        let hub = async {
            let conn = server.accept().await.unwrap().await;
            if wrong_pin { assert!(conn.is_err()); return; }
            let conn = conn.unwrap();
            assert!(forward_quic::authenticate(&conn, |_| None::<()>).await.is_err());
            conn.close(1u32.into(), b"bad ticket");
        };
        let agent = forward_quic::connect(&client,server.local_addr().unwrap(),&offer);
        let (_,result) = timeout(Duration::from_secs(5),async { tokio::join!(hub,agent) }).await.unwrap();
        assert!(result.is_err());
    }
}

#[tokio::test(start_paused = true)]
async fn quic_alone_keeps_the_same_application_across_wss_loss_then_wss_takes_over() {
    timeout(Duration::from_secs(90), async {
        let net = Arc::new(Network::default());
        let (hub,agent) = pair(net.clone()).await;
        let (a,ar) = offers();
        let (b,br) = offers();
        let mut f = mixed_fixture(0, Duration::ZERO, true, [ar,br],20).await;
        let mut app = f.open(1).await;
        let request = b"POST /once HTTP/1.1\r\nContent-Length: 3\r\n\r\nabc";
        let mut encoder = tunnel_mux::AdaptiveCompressor::new(false);
        f.send(encoder.encode_data(1,request).unwrap()).await;
        let mut got = vec![0; request.len()];
        app.read_exact(&mut got).await.unwrap();
        assert_eq!(&got,request);
        a.send(hub.clone()).await.unwrap();
        b.send(agent).await.unwrap();
        for cut in f.cuts.drain(..) { cut.send(()).unwrap(); }
        sleep(Duration::from_millis(10)).await;
        app.write_all(b"quic").await.unwrap();
        assert_eq!(f.next().await,(1,MuxKind::Data,b"quic".to_vec()));
        assert_eq!(f.repairs.load(Relaxed),0);
        hub.close(0u32.into(),b"cut");
        sleep(Duration::from_millis(10)).await;
        app.write_all(b"replayed").await.unwrap();
        assert_eq!(f.next().await,(1,MuxKind::Data,b"replayed".to_vec()));
        assert_eq!(f.repairs.load(Relaxed),2);
        let (hub2,agent2) = pair(net).await;
        a.send(hub2).await.unwrap();
        b.send(agent2).await.unwrap();
        f.send(encoder.encode_data(1,b"end").unwrap()).await;
        f.send(tunnel_mux::encode_fin(1)).await;
        let mut tail = vec![];
        app.read_to_end(&mut tail).await.unwrap();
        assert_eq!(tail,b"end");
        assert!(f.local.try_recv().is_err());
    }).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn lossy_quic_and_wss_same_lane_bulk_stream_and_blackhole() {
    // The two streams share one lane, not just two simultaneous fixtures.
    // Compare the same seeded WSS network, payload and event schedule.
    // Suppress all UDP replies for 21 seconds during the mixed run.
    let mut seed = 0x14235011u32;
    let bytes: Vec<u8> = (0..1024*1024).map(|_| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed as u8
    }).collect();
    let scenarios = [2000,10000].into_iter().flat_map(|rtt| {
        [None, Some(0), Some(0x641a), Some(0xba12), Some(0x14cc)].map(|pattern| (rtt,pattern))
    });
    for (rtt, pattern) in scenarios {
        let mixed = pattern.is_some();
        timeout(Duration::from_secs(86400), async {
            let net = Arc::new(Network { pattern: pattern.unwrap_or_default(), ..Default::default() });
            net.rtt.store(rtt, Relaxed);
            let (a, ar) = offers();
            let (b, br) = offers();
            let mut f = if mixed {
                let (hub, agent) = pair(net.clone()).await;
                a.send(hub).await.unwrap();
                b.send(agent).await.unwrap();
                mixed_fixture(rtt as u64, Duration::ZERO, true, [ar,br],20).await
            } else {
                fixture(rtt as u64, Duration::ZERO, true).await
            };
            let mut file = f.open(1).await;
            let mut app = f.open(2).await;
            f.send(tunnel_mux::encode_fin(1)).await;
            f.send(tunnel_mux::encode_fin(2)).await;
            net.loss.store(true, Relaxed);
            let start = Instant::now();
            let file_writer = async {
                file.write_all(&bytes).await.unwrap();
                file.shutdown().await.unwrap();
            };
            let events = async {
                for n in 0..32u8 {
                    if n == 1 { net.offline.store(true, Relaxed); }
                    if n == 8 { net.offline.store(false, Relaxed); }
                    app.write_all(&[n]).await.unwrap();
                    sleep(Duration::from_secs(3)).await;
                }
                app.shutdown().await.unwrap();
            };
            let mut offset = 0;
            let mut stream = vec![];
            let mut delays = Vec::new();
            let receive = async {
                let mut ended = [false;2];
                let mut before_bulk_fin = false;
                let mut credit = 0;
                while !ended.iter().all(|&fin| fin) {
                    let (id,kind,body) = f.next().await;
                    assert!(!ended[id as usize - 1]);
                    match (id,kind) {
                        (1,MuxKind::Data) => {
                            assert!(bytes[offset..].starts_with(&body));
                            offset += body.len();
                            credit += body.len();
                            if credit >= 256 * 1024 {
                                f.send(tunnel_mux::encode_window_update(1,credit as u32)).await;
                                credit = 0;
                            }
                        }
                        (2,MuxKind::Data) => {
                            before_bulk_fin |= !ended[0];
                            for &value in &body {
                                delays.push(start.elapsed().saturating_sub(Duration::from_secs(3 * value as u64)));
                            }
                            stream.extend_from_slice(&body);
                        }
                        (_,MuxKind::Fin) => ended[id as usize - 1] = true,
                        _ => panic!("unexpected frame {id}/{kind:?} at {offset}"),
                    }
                }
                assert!(before_bulk_fin);
                assert!(f.local.try_recv().is_err());
                f.wait_idle().await;
            };
            tokio::join!(file_writer,events,receive);
            assert_eq!(offset,bytes.len());
            assert_eq!(stream, (0..32).collect::<Vec<_>>());
            let total = net.total.load(Relaxed);
            let lost = net.dropped.load(Relaxed);
            if mixed { assert!(total > 10 && lost > 0); }
            delays.sort();
            eprintln!("mixed={mixed} RTT={rtt}ms, QUIC drops={lost}/{total}, WSS retries={}/{}, delivered={offset}+{} events in {:?}, event p50={:?} max={:?} pattern={pattern:?}",
                f.counts[1].load(Relaxed), f.counts[0].load(Relaxed), stream.len(),
                start.elapsed(),delays[15],delays[31]);
        }).await.unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn quic_delivers_interactive_traffic_while_another_application_and_both_wss_are_blocked() {
    for rtt in [2000, 10000] {
        timeout(Duration::from_secs(240), async {
            let net = Arc::new(Network::default());
            net.rtt.store(rtt,Relaxed);
            let (hub, agent) = pair(net.clone()).await;
            let (a,ar) = offers();
            let (b,br) = offers();
            a.send(hub).await.unwrap();
            b.send(agent).await.unwrap();
            let mut f = mixed_fixture(rtt as u64,Duration::ZERO,true,[ar,br],600).await;
            let _blocked = f.open(1).await;
            let mut live = f.open(2).await;
            for cut in f.cuts.drain(..) { cut.send(()).unwrap(); }
            sleep(Duration::from_millis(20)).await;
            let mut encoder = tunnel_mux::AdaptiveCompressor::new(false);
            // A stalled local service exhausts the 32 KiB duplex pipe.
            for n in 0..8 {
                f.send(encoder.encode_data(1,&[n;8192]).unwrap()).await;
            }
            f.send(encoder.encode_data(2,b"ok").unwrap()).await;
            let mut buf = [0;2];
            live.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf,b"ok");
            live.write_all(b"response").await.unwrap();
            assert_eq!(f.next().await,(2,MuxKind::Data,b"response".to_vec()));
            assert_eq!(f.repairs.load(Relaxed),0);
            assert!(f.local.try_recv().is_err());
        }).await.unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn quic_can_open_before_either_wss_data_socket() {
    let (hub,agent) = pair(Default::default()).await;
    let (a,ar) = offers();
    let (b,br) = offers();
    a.send(hub).await.unwrap();
    b.send(agent).await.unwrap();
    timeout(Duration::from_secs(1), async {
        let (mut tx,mut rx,driver) = quic_only(ar,false).await;
        let (mut peer,mut back,other) = quic_only(br,true).await;
        let check = async {
            tx.send(frame(1)).await.unwrap();
            assert_eq!(receive(&mut back).await,frame(1));
            peer.send(frame(2)).await.unwrap();
            assert_eq!(receive(&mut rx).await,frame(2));
        };
        tokio::select! {
            _ = driver => panic!("hub stopped"),
            _ = other => panic!("agent stopped"),
            _ = check => {}
        }
    }).await.unwrap();
}

async fn quic_only(quic: Option<resume::Repair<Connection>>, passive: bool) -> resume::Transport<Message> {
    let bad: tunnel_pair::Dial<Ws,()> = Box::pin(async { Err(()) });
    let slow: tunnel_pair::Dial<Ws,()> = Box::pin(std::future::pending());
    let ready = resume::connect(bad,Some(slow),quic,Duration::from_secs(30)).await.unwrap();
    let quality = resume::Quality::new(LinkTiming::Slow);
    let repair: resume::Repair<Ws> = Arc::new(|_| Box::pin(std::future::pending()));
    let codec = resume::Codec {
        data: |m| if let Message::Binary(b) = m { Some(b.as_ref()) } else { None },
        binary: |b| Message::Binary(b.into()), heartbeat: || Message::Pong(Default::default()),
        closed: |m| matches!(m, Message::Close(_)),
    };
    resume::split(ready,passive,repair,codec,quality,None)
}

#[tokio::test(start_paused = true)]
async fn peer_stopping_one_quic_stream_replays_only_that_application_on_the_same_connection() {
    let (hub,agent) = pair(Default::default()).await;
    let (a,ar) = offers();
    a.send(hub).await.unwrap();
    let (mut tx,_rx,driver) = quic_only(ar,false).await;
    async fn read(rx: &mut quinn::RecvStream) -> (u32,u64,Vec<u8>) {
        let mut prefix = [0;4];
        rx.read_exact(&mut prefix).await.unwrap();
        let mut raw = vec![0;u32::from_be_bytes(prefix) as usize];
        rx.read_exact(&mut raw).await.unwrap();
        (u32::from_be_bytes(raw[1..5].try_into().unwrap()),
            u64::from_be_bytes(raw[5..13].try_into().unwrap()),raw[resume::HEADER..].to_vec())
    }
    let check = async {
        for id in [1,2] {
            tx.send(Message::Binary(tunnel_mux::encode_open(id,9012).into())).await.unwrap();
        }
        let mut one = agent.accept_uni().await.unwrap();
        let mut two = agent.accept_uni().await.unwrap();
        let x = read(&mut one).await;
        let y = read(&mut two).await;
        assert_ne!(x.0,y.0);
        if x.0 == 2 { std::mem::swap(&mut one,&mut two); }
        one.stop(1u32.into()).unwrap();
        sleep(Duration::from_millis(20)).await;
        for id in [1,2] {
            tx.send(Message::Binary(tunnel_mux::encode_fin(id).into())).await.unwrap();
        }
        assert_eq!(read(&mut two).await,(2,2,tunnel_mux::encode_fin(2)));
        let mut repaired = agent.accept_uni().await.unwrap();
        assert_eq!(read(&mut repaired).await,(1,1,tunnel_mux::encode_open(1,9012)));
        assert_eq!(read(&mut repaired).await,(1,2,tunnel_mux::encode_fin(1)));
        assert!(agent.close_reason().is_none());
    };
    tokio::select! {
        _ = driver => panic!("lane stopped"),
        result = timeout(Duration::from_secs(5),check) => result.unwrap(),
    }
}

#[tokio::test(start_paused = true)]
async fn two_apps_survive_repeated_complete_outages_without_redial_or_cross_delivery() {
    timeout(Duration::from_secs(600), async {
        let (a,ar) = offers();
        let (b,br) = offers();
        let mut f = mixed_fixture(0,Duration::ZERO,true,[ar,br],12).await;
        let mut one = f.open(1).await;
        f.send(tunnel_mux::encode_open(2,PORT+1)).await;
        let mut two = f.local.recv().await.unwrap();
        let mut encoder = tunnel_mux::AdaptiveCompressor::new(false);
        let mut quic: Option<Connection> = None;
        for round in 0..20 {
            if let Some(old) = quic.take() { old.close(0u32.into(),b"cut UDP"); }
            sleep(Duration::from_millis(100)).await;
            // The previous WSS repair has to carry this without QUIC.
            one.write_all(&[round,1]).await.unwrap();
            assert_eq!(f.next().await, (1,MuxKind::Data,vec![round,1]));
            for cut in f.cuts.drain(..) { cut.send(()).unwrap(); }
            sleep(Duration::from_secs(1)).await;
            f.send(encoder.encode_data(1,&[round,11]).unwrap()).await;
            f.send(encoder.encode_data(2,&[round,22]).unwrap()).await;
            two.write_all(&[round,2]).await.unwrap();
            assert!(timeout(Duration::from_secs(1),f.next()).await.is_err());
            let (hub,agent) = pair(Default::default()).await;
            a.send(hub.clone()).await.unwrap();
            b.send(agent).await.unwrap();
            quic = Some(hub);
            // Only the new QUIC connection can deliver this backlog.
            let mut buf = [0;2];
            one.read_exact(&mut buf).await.unwrap();
            assert_eq!(buf,[round,11]);
            two.read_exact(&mut buf).await.unwrap();
            assert_eq!(buf,[round,22]);
            assert_eq!(f.next().await, (2,MuxKind::Data,vec![round,2]));
            assert_eq!(f.repairs.load(Relaxed),round as usize * 2);
            while f.repairs.load(Relaxed) < (round as usize + 1)*2 {
                sleep(Duration::from_millis(100)).await;
            }
            sleep(Duration::from_secs(2)).await;
            for handle in f.replacement_cuts.lock().unwrap().iter_mut() {
                f.cuts.push(handle.take().unwrap());
            }
            assert!(f.local.try_recv().is_err());
        }
        for id in [1,2] { f.send(tunnel_mux::encode_fin(id)).await; }
        for app in [&mut one,&mut two] {
            assert_eq!(app.read(&mut [0]).await.unwrap(),0);
            app.shutdown().await.unwrap();
        }
        f.wait_idle().await;
    }).await.unwrap();
}
