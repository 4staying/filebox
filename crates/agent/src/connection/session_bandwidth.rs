//! Uplink priority for file reads and loopback web forwarding.
//! Foreground writers only report bytes. Only Sessions may wait, and the
//! two Sessions sockets share a single schedule for this registration.
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::time::Instant;

const BUCKET_MS: u64 = 500;
const BUCKETS: usize = 5;

pub(crate) struct SessionBandwidth {
    start: Instant,
    // Upper 32 bits are a half-second time slot, low 32 bits are wire bytes.
    // Concurrent writers never take a lock or call into an async task.
    recent: [AtomicU64; BUCKETS],
    next: tokio::sync::Mutex<Instant>,
}

impl SessionBandwidth {
    // Shared across both readers, including when only the Hub sees congestion.
    pub(super) const MIN_RATE: u64 = 64 * 1024;

    pub(crate) fn new() -> Self {
        let start = Instant::now();
        Self { start, recent: Default::default(), next: tokio::sync::Mutex::new(start) }
    }

    fn tick(&self) -> u64 {
        self.start.elapsed().as_millis() as u64 / BUCKET_MS
    }

    pub(crate) fn foreground(&self, bytes: usize) {
        let tick = self.tick();
        let slot = &self.recent[tick as usize % BUCKETS];
        let _ = slot.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |old| {
            if old >> 32 > tick { return None; }
            let count = if old >> 32 == tick { old as u32 } else { 0 };
            Some((tick << 32) | count.saturating_add(bytes as u32) as u64)
        });
    }

    /// Reserve roughly 1/8 of recent foreground throughput for Sessions (floor 64 KiB/s).
    /// Keep progress on narrow links. Small control messages alone and idle
    /// tunnel sockets don't count as a busy transfer.
    pub(super) fn rate(&self) -> Option<u64> {
        let tick = self.tick();
        let bytes: u64 = self.recent.iter()
            .map(|slot| slot.load(Ordering::Relaxed))
            .filter(|v| tick.saturating_sub(v >> 32) < BUCKETS as u64)
            .map(|v| v as u32 as u64)
            .sum();
        if bytes < 32 * 1024 { return None; }
        let span = BUCKET_MS * (BUCKETS as u64 - 1);
        Some((bytes * 1000 / span / 8).max(Self::MIN_RATE))
    }

    /// Raw recent foreground send rate in bytes/sec over the current rolling window.
    pub(crate) fn foreground_bps(&self) -> u64 {
        let tick = self.tick();
        let bytes: u64 = self.recent.iter()
            .map(|slot| slot.load(Ordering::Relaxed))
            .filter(|v| tick.saturating_sub(v >> 32) < BUCKETS as u64)
            .map(|v| v as u32 as u64)
            .sum();
        bytes * 1000 / (BUCKET_MS * (BUCKETS as u64 - 1))
    }

    pub(super) async fn pace(&self, bytes: usize, rate: u64) {
        let mut next = self.next.lock().await;
        if *next > Instant::now() {
            tokio::time::sleep_until(*next).await;
        }
        // No stored credits or catch-up bursts after a stalled socket.
        *next = Instant::now() + Duration::from_secs_f64(bytes as f64 / rate as f64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn shared_pacing_expires_and_ignores_idle_heartbeats() {
        let meter = SessionBandwidth::new();
        meter.foreground(128);
        assert_eq!(meter.rate(), None);
        meter.foreground(64 * 1024);
        let start = Instant::now();
        let rate = meter.rate().unwrap();
        assert_eq!(rate, 64 * 1024);
        meter.pace(64 * 1024, rate).await;
        // Independent sockets draw from a single serialized schedule.
        tokio::join!(meter.pace(64 * 1024, rate), meter.pace(64 * 1024, rate));
        assert_eq!(start.elapsed(), Duration::from_secs(2));
        meter.foreground(4 * 1024 * 1024);
        assert!(meter.rate().unwrap() >= 64 * 1024);
        tokio::time::advance(Duration::from_secs(3)).await;
        meter.foreground(128);
        assert_eq!(meter.rate(), None);
    }
}
