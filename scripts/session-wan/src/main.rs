// Isolated, loopback-only TCP bridge. Every connection crosses the same two
// IP queues, including TCP ACKs, retransmissions and WebSocket upgrades.
use smoltcp::iface::{Config, Interface, SocketHandle, SocketSet};
use smoltcp::phy::{Device, DeviceCapabilities, Medium, RxToken, TxToken};
use smoltcp::socket::tcp::{CongestionControl, Socket, SocketBuffer, State};
use smoltcp::time::Instant;
use smoltcp::wire::{HardwareAddress, IpCidr, Ipv4Address};
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant as Clock};

#[derive(Default)]
struct Nic {
    inbound: VecDeque<Vec<u8>>,
    outbound: Vec<Vec<u8>>,
}
struct Rx(Vec<u8>);
struct Tx<'a>(&'a mut Vec<Vec<u8>>);
impl RxToken for Rx {
    fn consume<R, F: FnOnce(&[u8]) -> R>(self, f: F) -> R { f(&self.0) }
}
impl TxToken for Tx<'_> {
    fn consume<R, F: FnOnce(&mut [u8]) -> R>(self, n: usize, f: F) -> R {
        let mut frame = vec![0; n];
        let result = f(&mut frame);
        self.0.push(frame);
        result
    }
}
impl Device for Nic {
    type RxToken<'a> = Rx;
    type TxToken<'a> = Tx<'a>;
    fn capabilities(&self) -> DeviceCapabilities {
        let mut caps = DeviceCapabilities::default();
        caps.medium = Medium::Ip;
        caps.max_transmission_unit = 1500;
        caps
    }
    fn receive(&mut self, _: Instant) -> Option<(Rx, Tx<'_>)> {
        self.inbound.pop_front().map(|frame| (Rx(frame), Tx(&mut self.outbound)))
    }
    fn transmit(&mut self, _: Instant) -> Option<Tx<'_>> { Some(Tx(&mut self.outbound)) }
}

struct Link {
    rate: f64,
    half_rtt: i64,
    jitter: i64,
    loss: f64,
    seed: u64,
    last_tx: i64,
    pending: VecDeque<(i64, Vec<u8>)>,
    bytes: u64,
    packets: u64,
    dropped: u64,
    overflow: u64,
}

fn random(mut x: u64) -> f64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    ((x ^ (x >> 31)) >> 11) as f64 / ((1u64 << 53) as f64)
}

impl Link {
    fn send(&mut self, now: i64, nic: &mut Nic) {
        for frame in nic.outbound.drain(..) {
            // Tail drop on a shared FIFO. A dropped-in-transit packet still
            // consumes wire time, but is never delivered to the remote TCP.
            if self.last_tx - now > (12 * self.half_rtt).max(150_000) {
                self.overflow += 1;
                continue;
            }
            self.last_tx = self.last_tx.max(now) + (frame.len() as f64 * 8.0 / self.rate).ceil() as i64;
            self.bytes += frame.len() as u64;
            self.packets += 1;
            if random(self.packets ^ self.seed) < self.loss {
                self.dropped += 1;
                continue;
            }
            // Correlated jitter, separate from the loss sequence. Preserve
            // packet ordering even on a downward step in propagation delay.
            let tick = (self.last_tx / 50_000) as u64;
            let variation = (2.0 * random(tick ^ self.seed ^ 0x12345678) - 1.0) * self.jitter as f64;
            let due = self.last_tx + self.half_rtt + variation as i64;
            let last = self.pending.back().map_or(0, |p| p.0);
            self.pending.push_back((last.max(due), frame));
        }
    }
    fn transmitted(&self, now: i64) -> u64 {
        let backlog = (self.last_tx - now).max(0) as f64 * self.rate / 8.0;
        self.bytes.saturating_sub(backlog as u64)
    }
    fn deliver(&mut self, now: i64, nic: &mut Nic) {
        while self.pending.front().is_some_and(|p| p.0 <= now) {
            nic.inbound.push_back(self.pending.pop_front().unwrap().1);
        }
    }
}

struct Host {
    iface: Interface,
    nic: Nic,
    sockets: SocketSet<'static>,
    streams: Vec<(TcpStream, SocketHandle, bool)>,
}
impl Host {
    fn new(ip: Ipv4Address) -> Self {
        let mut nic = Nic::default();
        let config = Config::new(HardwareAddress::Ip);
        let mut iface = Interface::new(config, &mut nic, Instant::from_micros(0));
        iface.update_ip_addrs(|a| a.push(IpCidr::new(ip.into(), 24)).unwrap());
        Self { iface, nic, streams: vec![], sockets: SocketSet::new(vec![]) }
    }
    fn add(&mut self, stream: TcpStream, port: u16, destination: Option<Ipv4Address>, window: usize) {
        stream.set_nonblocking(true).unwrap();
        stream.set_nodelay(true).unwrap();
        let buf = || SocketBuffer::new(vec![0; window]);
        let mut socket = Socket::new(buf(), buf());
        socket.set_congestion_control(CongestionControl::Cubic);
        socket.set_nagle_enabled(false);
        socket.set_ack_delay(None);
        match destination {
            Some(ip) => socket.connect(self.iface.context(), (ip, port), port).unwrap(),
            None => socket.listen(port).unwrap(),
        }
        self.streams.push((stream, self.sockets.add(socket), false));
    }
    fn poll(&mut self, now: i64) {
        let ts = Instant::from_micros(now);
        self.iface.poll(ts, &mut self.nic, &mut self.sockets);
        self.streams.retain_mut(|(stream, handle, shutdown)| {
            let s = self.sockets.get_mut::<Socket>(*handle);
            if matches!(s.state(), State::Closed | State::TimeWait) {
                self.sockets.remove(*handle);
                return false;
            }
            if s.can_send() {
                let result = s.send(|dst| match stream.read(dst) {
                    Ok(n) => (n, Ok(n)),
                    Err(e) => (0, Err(e)),
                }).unwrap();
                match result {
                    Ok(0) => s.close(),
                    Err(e) if e.kind() != io::ErrorKind::WouldBlock => s.abort(),
                    _ => {}
                }
            }
            if s.can_recv() {
                let result = s.recv(|src| match stream.write(src) {
                    Ok(n) => (n, Ok(())),
                    Err(e) => (0, Err(e)),
                }).unwrap();
                if result.is_err_and(|e| e.kind() != io::ErrorKind::WouldBlock) { s.abort(); }
            } else if !*shutdown && s.state() == State::CloseWait {
                let _ = stream.shutdown(std::net::Shutdown::Write);
                *shutdown = true;
            }
            true
        });
        self.iface.poll(ts, &mut self.nic, &mut self.sockets);
    }
}

fn main() {
    let args: Vec<_> = std::env::args().collect();
    assert_eq!(args.len(), 7, "hub_port Mbps RTT_ms jitter_each_way_ms loss_percent seed");
    let hub: u16 = args[1].parse().unwrap();
    let link = |seed| Link {
        rate: args[2].parse().unwrap(),
        half_rtt: args[3].parse::<i64>().unwrap() * 500,
        jitter: args[4].parse::<i64>().unwrap() * 1000,
        loss: args[5].parse::<f64>().unwrap() / 100.0,
        seed: args[6].parse::<u64>().unwrap() ^ seed,
        pending: VecDeque::new(), last_tx: 0, packets: 0, bytes: 0, dropped: 0, overflow: 0,
    };
    let (mut up, mut down) = (link(0x243f6a88), link(0x85a308d3));
    assert!(up.rate > 0. && up.half_rtt >= up.jitter && (0.0..1.0).contains(&up.loss));
    // One base bandwidth-delay product per flow. Without a bounded
    // advertised receive window bursty virtual NIC writes can inject
    // several seconds of traffic in one poll on a narrow uplink.
    let window = ((up.half_rtt as f64 * 2.0 * up.rate / 8.0) as usize).clamp(16384, 512 * 1024);
    let ip = Ipv4Address::new(10, 2, 0, 2);
    let mut a = Host::new(Ipv4Address::new(10, 2, 0, 1));
    let mut b = Host::new(ip);
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    println!("{}", listener.local_addr().unwrap().port());
    // A slow host-side connect must not stop the virtual clocks or freeze
    // unrelated established sockets during repair. Bound pending handoffs.
    let (pending, accepted) = std::sync::mpsc::sync_channel(16);
    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            let Ok(stream) = incoming else { break; };
            let address = (std::net::Ipv4Addr::LOCALHOST, hub).into();
            if let Ok(dst) = TcpStream::connect_timeout(&address, Duration::from_secs(30)) {
                if pending.send((stream, dst)).is_err() { break; }
            }
        }
    });
    let clock = Clock::now();
    let mut port = 1000;
    let mut report = 0;
    loop {
        if let Ok((stream, dst)) = accepted.try_recv() {
            port += 1;
            a.add(stream, port, Some(ip), window);
            b.add(dst, port, None, window);
        }
        let now = clock.elapsed().as_micros() as i64;
        up.deliver(now, &mut b.nic);
        down.deliver(now, &mut a.nic);
        a.poll(now);
        b.poll(now);
        up.send(now, &mut a.nic);
        down.send(now, &mut b.nic);
        if now >= report {
            println!("{now} {} {} {} {} {} {} {}", up.transmitted(now), down.transmitted(now), up.packets, down.packets,
                up.dropped, down.dropped, up.overflow + down.overflow);
            report = now + 100_000;
        }
        std::thread::sleep(Duration::from_micros(350));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link() -> Link {
        Link {
            rate: 8.0, half_rtt: 20_000, jitter: 0, loss: 0.0, seed: 9,
            last_tx: 0, pending: VecDeque::new(), bytes: 0, packets: 0, dropped: 0, overflow: 0,
        }
    }

    #[test]
    fn flows_share_wire_time_and_a_lost_packet_still_consumes_it() {
        let mut path = link();
        let mut nic = Nic::default();
        for id in 1..=3 {
            path.loss = if id == 2 { 1.0 } else { 0.0 };
            nic.outbound.push(vec![id; 1000]);
            path.send(0, &mut nic);
        }
        assert_eq!(path.transmitted(1500), 1500);
        assert_eq!(path.dropped, 1);
        path.deliver(20_999, &mut nic);
        assert!(nic.inbound.is_empty());
        path.deliver(22_999, &mut nic);
        assert_eq!(nic.inbound.pop_front().unwrap()[0], 1);
        assert!(nic.inbound.is_empty());
        path.deliver(23_000, &mut nic);
        assert_eq!(nic.inbound.pop_front().unwrap()[0], 3);
    }

    #[test]
    fn jitter_preserves_order_and_backlog_is_bounded() {
        let mut path = link();
        path.jitter = 18_000;
        let mut nic = Nic::default();
        for _ in 0..500 { nic.outbound.push(vec![0; 1500]); }
        path.send(0, &mut nic);
        assert!(path.overflow > 0);
        assert!(path.last_tx <= 12 * path.half_rtt + 1500);
        assert!(path.pending.iter().map(|p| p.0).is_sorted());
        assert_eq!(path.overflow + path.packets, 500);
    }
}
