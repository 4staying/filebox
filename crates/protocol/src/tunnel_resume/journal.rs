//! One cumulative ACK space per application and direction. A slow consumer
//! cannot hold a shared log head. Only the owning flow is reset on overflow.
use super::*;
use crate::tunnel_mux::{self, MuxKind, RST_FLOW_CONTROL};
use std::collections::BTreeMap;

pub(super) const QUIC: usize = 2;
const PER_FLOW_RESERVE: usize = 128 * 1024;
const SHARED_BYTES: usize = 16 * 1024 * 1024;
const MAX_FLOWS: usize = 512;
// Protect small OPEN/credit/event bursts even when other streams saturate
// the shared pool with thousands of single-byte messages.
const RESERVED_FRAMES: usize = 16;
const SHARED_FRAMES: usize = 32768 - MAX_FLOWS * RESERVED_FRAMES;

#[derive(Default, Clone, Copy)]
struct Cursor {
    sent: u64,
    ack: u64,
}

#[derive(Default)]
struct Flow {
    window: Window,
    cursor: [Cursor; 3],
    quic: Option<Arc<Notify>>,
    exposed: u64,
    local_fin: bool,
    remote_fin: bool,
    terminal: bool,
}

impl Flow {
    fn done(&self) -> bool {
        (self.terminal || (self.local_fin && self.remote_fin))
            && self.window.outstanding.is_empty()
            && self.cursor.iter().any(|c| c.ack == self.window.delivered)
    }

    fn wake(&self) {
        if let Some(wake) = &self.quic { wake.notify_one(); }
    }

    fn reset(&mut self, id: u32, code: u8) {
        // RST alone may skip a missing prefix. Never let a cancelled or
        // over-budget flow consume space reserved for unrelated requests.
        self.window.acked += self.window.outstanding.len() as u64;
        self.window.outstanding.clear();
        self.window.bytes = 0;
        self.window.last_progress = None;
        self.window.push(&tunnel_mux::encode_rst(id, code));
        self.terminal = true;
        self.wake();
    }

    fn interactive(&self, slot: usize) -> bool {
        let w = &self.window;
        let index = self.cursor[slot].sent.saturating_sub(w.acked) as usize;
        w.outstanding.get(index).is_some_and(|(_,bytes)|
            bytes.len() <= tunnel_mux::MUX_INTERACTIVE_THRESHOLD + tunnel_mux::MUX_HEADER_LEN)
            || (index >= w.outstanding.len() && self.cursor[slot].ack < w.delivered)
    }

    fn next(&mut self, id: u32, path: usize, hedge: Duration, wait: &mut Instant) -> Option<Vec<u8>> {
        let cursor = &mut self.cursor[path];
        let w = &self.window;
        cursor.sent = cursor.sent.max(w.acked);
        if let Some((at, bytes)) = w.outstanding.get((cursor.sent - w.acked) as usize) {
            // Keep the secondary WSS available for *other* applications
            // while this bulk stream is advancing on a primary. An old
            // enqueue timestamp alone must not trigger a full backup dump.
            let base = if path == 1 && !hedge.is_zero() {
                w.last_progress.unwrap_or(*at).max(*at)
            } else { *at };
            let due = base + hedge;
            let interactive = bytes.len() <= tunnel_mux::MUX_INTERACTIVE_THRESHOLD + tunnel_mux::MUX_HEADER_LEN;
            // Holding the interactive copy for two bulk hedge intervals
            // adds up to 24 seconds when both primary paths go silent.
            if interactive || due <= Instant::now() {
                cursor.sent += 1;
                self.exposed = self.exposed.max(cursor.sent);
                cursor.ack = w.delivered;
                return Some(encode(id, cursor.sent, cursor.ack, bytes));
            }
            *wait = (*wait).min(due);
        }
        if cursor.ack < w.delivered {
            cursor.ack = w.delivered;
            return Some(encode(id, 0, w.delivered, &[]));
        }
        None
    }
}

// Compact contiguous retired IDs. A late second copy of OPEN must never
// dial the local application a second time, even after hours of traffic.
#[derive(Default)]
struct Retired(BTreeMap<u32, u32>);

impl Retired {
    fn contains(&self, id: u32) -> bool {
        self.0.range(..=id).next_back().is_some_and(|(_, end)| *end >= id)
    }
    fn insert(&mut self, id: u32) {
        if self.contains(id) { return; }
        let start = self.0.range(..id).next_back()
            .filter(|(_, end)| **end == id - 1).map(|(start, _)| *start).unwrap_or(id);
        let end = id.checked_add(1).and_then(|next| self.0.remove(&next)).unwrap_or(id);
        self.0.insert(start, end);
    }
}

#[derive(Default)]
pub(super) struct Journal {
    flows: BTreeMap<u32, Flow>,
    retired: Retired,
    online: [bool; 3],
    offline_since: Option<Instant>,
    new_writer: bool,
    burst: [u8; 2],
    shared: usize,
    shared_frames: usize,
}

impl Journal {
    pub fn attach(&mut self, slot: usize) {
        self.online[slot] = true;
        self.offline_since = None;
        if slot == QUIC { self.new_writer = true; }
        for f in self.flows.values_mut() {
            f.cursor[slot] = Cursor::default();
            if slot == QUIC { f.quic = None; }
        }
    }

    pub fn detach(&mut self, slot: usize) {
        self.online[slot] = false;
        if !self.online.contains(&true) { self.offline_since.get_or_insert_with(Instant::now); }
    }

    pub fn online(&self, slot: usize) -> bool { self.online[slot] }
    pub fn outage_deadline(&self) -> Option<Instant> {
        self.offline_since.map(|start| start + RECOVERY)
    }

    fn reap(&mut self) {
        self.flows.retain(|&id, f| {
            if !f.done() { return true; }
            self.retired.insert(id);
            f.wake();
            false
        });
    }

    fn ensure(&mut self, id: u32) -> io::Result<()> {
        if self.flows.contains_key(&id) { return Ok(()); }
        if self.flows.len() >= MAX_FLOWS { self.reap(); }
        if self.flows.len() >= MAX_FLOWS || self.retired.0.len() > MAX_FLOWS * 2 {
            return Err(io::Error::other("forward stream limit exceeded"));
        }
        self.flows.insert(id, Flow::default());
        self.new_writer = true;
        Ok(())
    }

    // Keep aggregate accounting consistent on ACK, RST, expiry and enqueue.
    fn update<T>(&mut self, id: u32, change: impl FnOnce(&mut Flow) -> T) -> T {
        let f = self.flows.get_mut(&id).unwrap();
        self.shared -= f.window.bytes.saturating_sub(PER_FLOW_RESERVE);
        self.shared_frames -= f.window.outstanding.len().saturating_sub(RESERVED_FRAMES);
        let result = change(f);
        self.shared += f.window.bytes.saturating_sub(PER_FLOW_RESERVE);
        self.shared_frames += f.window.outstanding.len().saturating_sub(RESERVED_FRAMES);
        f.wake();
        result
    }

    /// Returns a local reset when an application's own window is exhausted.
    pub fn queue(&mut self, body: &[u8]) -> io::Result<Option<Vec<u8>>> {
        let (h, payload) = tunnel_mux::decode_header(body, true).map_err(|_| invalid())?;
        let id = h.stream_id;
        if id == 0 { return Err(invalid()); }
        if self.retired.contains(id) { return Ok(None); }
        if !self.flows.contains_key(&id) && self.flows.len() >= MAX_FLOWS {
            self.reap();
            if self.flows.len() >= MAX_FLOWS {
                // High churn can leave many closing streams awaiting ACKs.
                // Reject only the new OPEN and suppress any already-queued data.
                self.retired.insert(id);
                return Ok(Some(tunnel_mux::encode_rst(id, tunnel_mux::RST_BUSY)));
            }
        }
        self.ensure(id)?;
        let shared_frames = self.shared_frames;
        let shared = self.shared;
        self.update(id, |f| {
            if f.terminal { return Ok(None); }
            if h.kind == MuxKind::Rst {
                // A cancelled request must not dial or execute on repair.
                // A receiver can accept a reset even if OPEN never arrived.
                f.reset(id, payload[0]);
                return Ok(None);
            }
            if f.local_fin && f.remote_fin { return Ok(None); }
            let before = f.window.bytes;
            let extra = (before + body.len()).saturating_sub(PER_FLOW_RESERVE)
                - before.saturating_sub(PER_FLOW_RESERVE);
            let full = f.window.outstanding.len() >= RESERVED_FRAMES && shared_frames >= SHARED_FRAMES;
            if full || shared + extra > SHARED_BYTES || !f.window.push(body) {
                f.reset(id, RST_FLOW_CONTROL);
                return Ok(Some(tunnel_mux::encode_rst(id, RST_FLOW_CONTROL)));
            }
            f.local_fin |= h.kind == MuxKind::Fin;
            Ok(None)
        })
    }

    /// Recover an identifiable stream violation locally. Never use a
    /// mismatched outer ID to reset a different application.
    pub fn dispatch(&mut self, raw: &[u8], quality: &Quality) -> io::Result<Option<Vec<u8>>> {
        match self.receive(raw, quality) {
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {
                let (id, _, _, body) = decode(raw)?;
                if !body.is_empty() {
                    let (h, _) = tunnel_mux::decode_header(body, true).map_err(|_| invalid())?;
                    if h.stream_id != id { return Err(error); }
                }
                let Some(flow) = self.flows.get(&id) else { return Err(error); };
                if flow.terminal { return Ok(None); }
                self.update(id, |f| f.reset(id, RST_FLOW_CONTROL));
                tracing::warn!(stream = id, "Resetting forward with invalid sequence or acknowledgement");
                Ok(Some(tunnel_mux::encode_rst(id, RST_FLOW_CONTROL)))
            }
            result => result,
        }
    }

    fn receive(&mut self, raw: &[u8], quality: &Quality) -> io::Result<Option<Vec<u8>>> {
        let (id, seq, ack, body) = decode(raw)?;
        if id == 0 { return Ok(None); }
        let kind = if seq != 0 {
            let (h, _) = tunnel_mux::decode_header(body, true).map_err(|_| invalid())?;
            if h.stream_id != id { return Err(invalid()); }
            Some(h.kind)
        } else { None };
        if self.retired.contains(id) {
            if seq != 0 {
                // The final ACK might have been lost. Acknowledge another
                // copy without re-delivering it or resurrecting a worker.
                // Late copies are not allowed to exhaust the slots for new
                // streams or disconnect a live transport under churn.
                if self.ensure(id).is_err() { return Ok(None); }
                self.update(id, |f| {
                    f.terminal = true;
                    f.window.delivered = f.window.delivered.max(seq);
                });
            }
            return Ok(None);
        }
        // Validate the whole envelope before committing either direction.
        // A corrupt record must not advance ACKs or allocate an orphan flow.
        let delivered = match self.flows.get(&id) {
            // Queued records that no path has picked up cannot have
            // been delivered. A forged high ACK must not drop those bytes.
            Some(f) if ack > f.exposed.max(f.window.acked) => return Err(invalid()),
            Some(f) => f.window.delivered,
            None if seq == 0 || ack != 0 => return Err(invalid()),
            None => 0,
        };
        if seq > delivered && kind != Some(MuxKind::Rst) && seq != delivered + 1 { return Err(invalid()); }
        if kind == Some(MuxKind::Open) && seq != 1 { return Err(invalid()); }
        self.ensure(id)?;
        self.update(id, |f| {
            let w = &mut f.window;
            w.acknowledge(ack, quality)?;
            if seq <= w.delivered { return Ok(None); }
            w.delivered = seq;
            if f.terminal { return Ok(None); }
            f.remote_fin |= kind == Some(MuxKind::Fin);
            if kind == Some(MuxKind::Rst) {
                w.acked += w.outstanding.len() as u64;
                w.outstanding.clear();
                w.last_progress = None;
                w.bytes = 0;
                f.terminal = true;
            }
            Ok(Some(body.to_vec()))
        })
    }

    pub fn next_ws(&mut self, slot: usize, after: &mut u32, link: LinkTiming, wait: &mut Instant) -> Option<Vec<u8>> {
        // A standby WSS must also cover a *silent* outage before the primary
        // reaches its idle timeout, without duplicating active bulk traffic
        // when QUIC is disabled. Never hold up the only live path.
        let base_hedge = match link {
            LinkTiming::Normal => Duration::from_millis(150),
            LinkTiming::Slow => Duration::from_secs(3),
            LinkTiming::Extreme => Duration::from_secs(12),
        };
        let hedge = if slot == 1 {
            if !self.online[0] {
                Duration::ZERO
            } else if self.online[QUIC] {
                base_hedge * 2
            } else {
                // On pure-WSS Normal links (which cover up to ~1s RTT), give
                // TCP retransmission and jitter room before duplicating bulk
                // chunks on the standby socket. Interactive frames still bypass
                // hedge completely (0ms wait on both sockets).
                match link {
                    LinkTiming::Normal => Duration::from_secs(1),
                    LinkTiming::Slow | LinkTiming::Extreme => base_hedge * 2,
                }
            }
        } else if self.online[QUIC] {
            base_hedge
        } else {
            Duration::ZERO
        };
        let next = after.wrapping_add(1);
        // Keep the mux's latency preference during replay as well. After
        // eight interactive records give a waiting bulk stream the first turn.
        let first = self.burst[slot] < 8;
        for interactive in [first, !first] {
            for range in [next..=u32::MAX, 0..=next.saturating_sub(1)] {
                for (&id, flow) in self.flows.range_mut(range) {
                    if flow.interactive(slot) != interactive { continue; }
                    if let Some(frame) = flow.next(id, slot, hedge, wait) {
                        *after = id;
                        self.burst[slot] = if interactive { self.burst[slot].saturating_add(1) } else { 0 };
                        return Some(frame);
                    }
                }
            }
        }
        None
    }

    pub fn writers(&mut self, available: usize) -> Vec<(u32, Arc<Notify>)> {
        if !std::mem::take(&mut self.new_writer) { return Vec::new(); }
        let mut ready = Vec::new();
        for (&id, f) in &mut self.flows {
            if f.quic.is_some() || f.done() { continue; }
            if ready.len() == available {
                self.new_writer = true;
                break;
            }
            let wake = Arc::new(Notify::new());
            f.quic = Some(wake.clone());
            ready.push((id, wake));
        }
        ready
    }

    /// A peer can stop one QUIC stream without losing the connection.
    /// Only the current writer may rewind, and only to the cumulative ACK.
    pub fn rewind_quic(&mut self, id: u32, wake: &Arc<Notify>) -> bool {
        let Some(f) = self.flows.get_mut(&id) else { return false; };
        if !f.quic.as_ref().is_some_and(|n| Arc::ptr_eq(n, wake)) { return false; }
        f.cursor[QUIC] = Cursor::default();
        true
    }

    pub fn next_quic(&mut self, id: u32, wake: &Arc<Notify>) -> Result<Option<Vec<u8>>, ()> {
        let f = self.flows.get_mut(&id).ok_or(())?;
        if !f.quic.as_ref().is_some_and(|n| Arc::ptr_eq(n, wake)) { return Err(()); }
        Ok(f.next(id, QUIC, Duration::ZERO, &mut Instant::now()))
    }

    pub fn expire(&mut self) -> Vec<Vec<u8>> {
        self.reap();
        let stalled: Vec<_> = self.flows.iter()
            .filter(|(_, f)| f.window.last_progress.is_some_and(|at| at.elapsed() >= RECOVERY))
            .map(|(&id, _)| id).collect();
        let mut resets = Vec::new();
        for id in stalled {
            if self.flows[&id].terminal {
                self.update(id, |f| {
                    f.window.acked += f.window.outstanding.len() as u64;
                    f.window.outstanding.clear();
                    f.window.bytes = 0;
                    f.window.last_progress = None;
                });
            } else {
                self.update(id, |f| f.reset(id, RST_FLOW_CONTROL));
                resets.push(tunnel_mux::encode_rst(id, RST_FLOW_CONTROL));
            }
        }
        resets
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_during_outage_does_not_replay_an_abandoned_post() {
        let mut j = Journal::default();
        j.queue(&tunnel_mux::encode_open(1, 9012)).unwrap();
        let post = tunnel_mux::AdaptiveCompressor::new(false)
            .encode_data(1, b"POST /submit HTTP/1.1\r\nContent-Length: 1\r\n\r\nx").unwrap();
        j.queue(&post).unwrap();
        let rst = tunnel_mux::encode_rst(1, tunnel_mux::RST_CLOSED);
        j.queue(&rst).unwrap();
        j.attach(0);
        j.attach(QUIC);
        let mut peer = Journal::default();
        let q = Quality::new(LinkTiming::Normal);
        let wire = j.next_ws(0, &mut 0, q.current(), &mut Instant::now()).unwrap();
        assert_eq!(decode(&wire).unwrap(), (1,3,0,rst.as_slice()));
        assert_eq!(peer.receive(&wire, &q).unwrap(), Some(rst));
        let (_, writer) = j.writers(1).pop().unwrap();
        assert_eq!(j.next_quic(1, &writer).unwrap().unwrap(), wire);
        assert!(peer.receive(&encode(1,1,0,&tunnel_mux::encode_open(1,9012)), &q).unwrap().is_none());
        assert!(peer.receive(&encode(1,2,0,&post), &q).unwrap().is_none());
        assert_eq!(j.flows[&1].window.outstanding.len(),1);
    }

    #[test]
    fn delayed_writer_admission_and_bad_ack_cannot_reset_a_sibling() {
        let mut j = Journal::default();
        j.attach(QUIC);
        for id in [1,2] { j.queue(&tunnel_mux::encode_open(id,9012)).unwrap(); }
        let first = j.writers(1);
        assert_eq!(first[0].0,1);
        assert!(j.writers(0).is_empty());
        let q = Quality::new(LinkTiming::Normal);
        assert_eq!(j.dispatch(&encode(1,0,99,&[]),&q).unwrap(),
            Some(tunnel_mux::encode_rst(1,RST_FLOW_CONTROL)));
        let second = j.writers(1);
        assert_eq!(second[0].0,2);
        let bytes = j.next_quic(2,&second[0].1).unwrap().unwrap();
        assert_eq!(decode(&bytes).unwrap().3,tunnel_mux::encode_open(2,9012));
        assert!(j.dispatch(&encode(2,0,1,&[]),&q).unwrap().is_none());
        assert!(!j.flows[&2].terminal);
        assert!(j.flows[&2].window.outstanding.is_empty());
    }

    #[test]
    fn shared_frame_exhaustion_preserves_a_sibling_control_and_data_budget() {
        let mut j = Journal::default();
        let mut codec = tunnel_mux::AdaptiveCompressor::new(false);
        for id in 1..=7 {
            let data = codec.encode_data(id,b"a").unwrap();
            for _ in 0..MAX_FRAMES {
                if j.shared_frames == SHARED_FRAMES { break; }
                assert!(j.queue(&data).unwrap().is_none());
            }
        }
        assert_eq!(j.shared_frames, SHARED_FRAMES);
        assert!(j.queue(&tunnel_mux::encode_open(8,9013)).unwrap().is_none());
        assert!(j.queue(&codec.encode_data(8,b"still live").unwrap()).unwrap().is_none());
        assert_eq!(j.queue(&codec.encode_data(7,b"too much").unwrap()).unwrap(),
            Some(tunnel_mux::encode_rst(7,RST_FLOW_CONTROL)));
        assert!(!j.flows[&8].terminal);
    }

    #[tokio::test(start_paused = true)]
    async fn full_recovery_budget_starts_at_last_detach_and_only_counts_contiguous_outage() {
        let mut j = Journal::default();
        j.attach(0);
        j.attach(QUIC);
        j.detach(0);
        tokio::time::advance(HEARTBEAT - Duration::from_millis(1)).await;
        assert!(j.outage_deadline().is_none());
        j.detach(QUIC);
        assert_eq!(j.outage_deadline(),Some(Instant::now()+RECOVERY));
        tokio::time::advance(RECOVERY-Duration::from_secs(1)).await;
        j.attach(1);
        j.detach(1);
        assert_eq!(j.outage_deadline(),Some(Instant::now()+RECOVERY));
    }

    #[test]
    fn invalid_sequence_cannot_acknowledge_the_replay_log() {
        let mut j = Journal::default();
        j.queue(&tunnel_mux::encode_open(1,9012)).unwrap();
        let q = Quality::new(LinkTiming::Normal);
        assert!(j.receive(&encode(1,0,1,&[]),&q).is_err());
        j.next_ws(0,&mut 0,q.current(),&mut Instant::now()).unwrap();
        assert!(j.receive(&encode(1,2,1,&tunnel_mux::encode_fin(1)),&q).is_err());
        assert_eq!(j.flows[&1].window.outstanding.len(),1);
        assert_eq!(j.flows[&1].window.acked,0);
    }

    #[test]
    fn replay_of_a_retired_open_never_recreates_the_application() {
        let mut j = Journal::default();
        let q = Quality::new(LinkTiming::Normal);
        let open = tunnel_mux::encode_open(1,9012);
        let raw = encode(1,1,0,&open);
        assert_eq!(j.receive(&raw,&q).unwrap(),Some(open));
        j.queue(&tunnel_mux::encode_rst(1,0)).unwrap();
        let frame = j.next_ws(0,&mut 0,LinkTiming::Normal,&mut Instant::now()).unwrap();
        assert_eq!(decode(&frame).unwrap().2,1);
        j.receive(&encode(1,0,1,&[]),&q).unwrap();
        j.reap();
        assert!(j.flows.is_empty());
        assert!(j.receive(&raw,&q).unwrap().is_none());
        let ack = j.next_ws(0,&mut 0,LinkTiming::Normal,&mut Instant::now()).unwrap();
        assert_eq!(decode(&ack).unwrap(),(1,0,1,&[][..]));
        for id in (3..10_000).step_by(2) { j.retired.insert(id); j.retired.insert(id-1); }
        assert_eq!(j.retired.0.len(),1);
    }

    #[tokio::test(start_paused = true)]
    async fn expiry_and_replay_pressure_only_reset_the_offender() {
        let mut j = Journal::default();
        j.queue(&tunnel_mux::encode_open(1,9012)).unwrap();
        tokio::time::advance(RECOVERY).await;
        j.queue(&tunnel_mux::encode_open(2,9013)).unwrap();
        assert_eq!(j.expire(),[tunnel_mux::encode_rst(1,RST_FLOW_CONTROL)]);
        let mut codec = tunnel_mux::AdaptiveCompressor::new(false);
        let data = codec.encode_data(3,&[9;65536]).unwrap();
        for _ in 0..MAX_BYTES/data.len() { assert_eq!(j.queue(&data).unwrap(), None); }
        assert_eq!(j.queue(&data).unwrap(),Some(tunnel_mux::encode_rst(3,RST_FLOW_CONTROL)));
        assert_eq!(j.shared,0);
        assert!(!j.flows[&2].terminal);
        assert_eq!(j.flows[&2].window.outstanding.len(),1);
        assert_eq!(j.flows.values().map(|f| f.window.outstanding.len()).sum::<usize>(),3);
    }

    #[tokio::test(start_paused = true)]
    async fn standby_wss_hedges_bulk_without_quic_and_takes_over_on_primary_drop() {
        let mut j = Journal::default();
        j.attach(0);
        j.attach(1);
        let q = Quality::new(LinkTiming::Normal);
        let mut encoder = tunnel_mux::AdaptiveCompressor::new(false);
        j.queue(&encoder.encode_data(1, &[7; 8192]).unwrap()).unwrap();
        // Primary WS (slot 0) sends bulk immediately when QUIC is disabled.
        let mut primary_after = 0;
        let primary = j.next_ws(0, &mut primary_after, q.current(), &mut Instant::now()).unwrap();
        assert_eq!(decode(&primary).unwrap().0, 1);
        // Standby WS (slot 1) sends interactive frames immediately...
        j.queue(&encoder.encode_data(2, b"evt").unwrap()).unwrap();
        let mut standby_after = 0;
        let interactive = j.next_ws(1, &mut standby_after, q.current(), &mut Instant::now()).unwrap();
        assert_eq!(decode(&interactive).unwrap().0, 2);
        // ...but does NOT duplicate active bulk traffic while slot 0 is healthy.
        assert!(j.next_ws(1, &mut standby_after, q.current(), &mut Instant::now()).is_none());
        // ...and does NOT duplicate bulk under ordinary jitter/RTO (< 1s on Normal).
        tokio::time::advance(Duration::from_millis(400)).await;
        assert!(j.next_ws(1, &mut standby_after, q.current(), &mut Instant::now()).is_none());
        // If slot 0 stalls past 1s on pure-WSS Normal, slot 1 hedges bulk.
        tokio::time::advance(Duration::from_millis(600)).await;
        let hedged = j.next_ws(1, &mut standby_after, q.current(), &mut Instant::now()).unwrap();
        assert_eq!(decode(&hedged).unwrap().0, 1);
        // Once slot 0 drops, slot 1 sends new bulk immediately with zero wait.
        j.queue(&encoder.encode_data(3, &[9; 8192]).unwrap()).unwrap();
        assert!(j.next_ws(1, &mut standby_after, q.current(), &mut Instant::now()).is_none());
        j.detach(0);
        let takeover = j.next_ws(1, &mut standby_after, q.current(), &mut Instant::now()).unwrap();
        assert_eq!(decode(&takeover).unwrap().0, 3);
    }

    #[tokio::test(start_paused = true)]
    async fn standby_sends_interactive_immediately_but_hedges_bulk_only_after_a_stall() {
        let mut j = Journal::default();
        for slot in [0,1,QUIC] { j.attach(slot); }
        let q = Quality::new(LinkTiming::Extreme);
        let mut encoder = tunnel_mux::AdaptiveCompressor::new(false);
        for _ in 0..2 { j.queue(&encoder.encode_data(1,&[7;8192]).unwrap()).unwrap(); }
        let (_,wake) = j.writers(1).pop().unwrap();
        j.next_quic(1,&wake).unwrap().unwrap();
        tokio::time::advance(Duration::from_secs(20)).await;
        j.receive(&encode(1,0,1,&[]),&q).unwrap();
        tokio::time::advance(Duration::from_secs(5)).await;
        j.queue(&encoder.encode_data(2,b"event").unwrap()).unwrap();
        let standby = |j: &mut Journal| j.next_ws(1,&mut 0,LinkTiming::Extreme,&mut Instant::now());
        assert_eq!(decode(&standby(&mut j).unwrap()).unwrap().0,2);
        assert!(standby(&mut j).is_none());
        tokio::time::advance(Duration::from_secs(19)).await;
        let frame = standby(&mut j).unwrap();
        let (id,seq,..) = decode(&frame).unwrap();
        assert_eq!((id,seq),(1,2));
    }

    #[tokio::test(start_paused = true)]
    async fn delayed_bulk_hedge_never_delays_a_sibling_and_repair_skips_acked_prefix() {
        let mut j = Journal::default();
        let q = Quality::new(LinkTiming::Extreme);
        j.attach(0);
        j.attach(QUIC);
        let data = tunnel_mux::AdaptiveCompressor::new(false).encode_data(1,&[1;8192]).unwrap();
        j.queue(&data).unwrap();
        j.queue(&tunnel_mux::encode_open(2,9013)).unwrap();
        let mut after = 0;
        let next = |j: &mut Journal, after: &mut u32| j.next_ws(0,after,LinkTiming::Extreme,&mut Instant::now());
        assert_eq!(decode(&next(&mut j,&mut after).unwrap()).unwrap().0,2);
        assert!(next(&mut j,&mut after).is_none());
        j.receive(&encode(2,0,1,&[]),&q).unwrap();
        j.detach(0);
        j.attach(0);
        tokio::time::advance(Duration::from_secs(12)).await;
        assert_eq!(decode(&next(&mut j,&mut after).unwrap()).unwrap().0,1);
        assert!(next(&mut j,&mut after).is_none());
        assert!(j.receive(&encode(1,1,0,&tunnel_mux::encode_fin(2)),&q).is_err());
        assert!(j.receive(&encode(1,0,2,&[]),&q).is_err());
    }
}
