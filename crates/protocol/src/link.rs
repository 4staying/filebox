//! Local deadlines for one Agent registration. No wire-format changes.
//! Each peer measures its own handshake rather than trusting a remote timeout.
use std::time::Duration;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum LinkTiming {
    #[default]
    Normal,
    Slow,
    Extreme,
}

impl LinkTiming {
    /// Wall time of a request and response, including retransmissions.
    /// A short sample must never shorten a deadline on a live connection.
    pub fn from_round_trip(elapsed: Duration) -> Self {
        if elapsed >= Duration::from_secs(6) {
            Self::Extreme
        } else if elapsed >= Duration::from_secs(1) {
            Self::Slow
        } else {
            Self::Normal
        }
    }

    fn seconds(self, normal: u64, slow: u64, extreme: u64) -> Duration {
        Duration::from_secs(match self {
            Self::Normal => normal,
            Self::Slow => slow,
            Self::Extreme => extreme,
        })
    }

    // Keep half-open detection fast on ordinary links. Allow several TCP
    // retransmission intervals on slow links, bounded even if no bytes arrive.
    pub fn control_write(self) -> Duration { self.seconds(10, 45, 90) }
    pub fn agent_idle(self) -> Duration { self.seconds(45, 120, 210) }
    pub fn hub_idle(self) -> Duration { self.seconds(90, 135, 225) }
    pub fn lane_open(self) -> Duration { self.seconds(30, 75, 150) }
    pub fn lane_write(self) -> Duration { self.seconds(25, 60, 120) }
    pub fn lane_idle(self) -> Duration { self.seconds(45, 120, 210) }

    // A large mux frame must be received in full before it can be dispatched.
    // Keep the fast-link wire maximum and flow-control accounting unchanged.
    pub fn chunk_bytes(self) -> usize {
        match self {
            Self::Normal => crate::tunnel_mux::MUX_MAX_DATA_CHUNK,
            Self::Slow => 16 * 1024,
            Self::Extreme => 8 * 1024,
        }
    }

    /// Elapsed time window during which receiving a `WindowUpdate` batch
    /// triggers doubling the per-stream BDP window (1 MiB -> 2 MiB -> 4 MiB).
    /// Scaling with RTT prevents high-latency links (e.g. 2000ms RTT) from
    /// staying permanently pinned at 1 MiB (512 KB/s).
    pub fn window_grow_interval(self) -> Duration {
        match self {
            Self::Normal => Duration::from_millis(500),
            Self::Slow => Duration::from_secs(3),
            Self::Extreme => Duration::from_secs(10),
        }
    }

    /// Denominator of `target_window` consumed before emitting a
    /// `WindowUpdate`. Reporting at 25% on slow/extreme links returns credit
    /// earlier so the sender keeps the high-RTT pipe filled without stalls.
    pub fn window_update_divisor(self) -> usize {
        match self {
            Self::Normal => 2,
            Self::Slow | Self::Extreme => 4,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_deadlines_leave_room_for_loss_recovery() {
        for (ms, profile) in [(80, LinkTiming::Normal), (2036, LinkTiming::Slow), (10000, LinkTiming::Extreme)] {
            let timing = LinkTiming::from_round_trip(Duration::from_millis(ms));
            assert_eq!(timing, profile);
            assert!(timing.lane_idle() > timing.lane_write());
            assert!(timing.agent_idle() < timing.hub_idle());
            assert!(timing.hub_idle() <= Duration::from_secs(240));
            assert!(timing.lane_open() > Duration::from_millis(5 * ms));
            assert!(timing.chunk_bytes() > crate::tunnel_mux::MUX_INTERACTIVE_THRESHOLD);
            assert!(timing.window_grow_interval() >= Duration::from_millis(500));
            assert!(matches!(timing.window_update_divisor(), 2 | 4));
        }
        assert!(LinkTiming::Slow.window_grow_interval() > Duration::from_millis(2000));
        assert_eq!(LinkTiming::Slow.window_update_divisor(), 4);
        assert_eq!(LinkTiming::Normal.window_update_divisor(), 2);
    }
}
