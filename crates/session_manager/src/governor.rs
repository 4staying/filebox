// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox resource governor.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Load-aware foreground protection for background session work. Sessions never become
//! a precondition for heartbeats, port forwarding, file previews, or directory browsing.
//! Uses hysteresis on recovery so load oscillations do not repeatedly start and stop jobs.

use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, Default)]
pub struct ForegroundSample {
    /// Recent main-socket foreground send rate in bytes per second (reads, previews, browsing).
    pub uplink_rate_bps: u64,
    /// File preview / read worker pool saturated.
    pub fs_workers_busy: bool,
    /// Workspace search running.
    pub search_inflight: bool,
    /// Main control socket currently disconnected / reconnecting.
    pub reconnecting: bool,
}

pub type ForegroundProbe = Arc<dyn Fn() -> ForegroundSample + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum PressureLevel {
    Idle,
    Light,
    Heavy,
}

#[derive(Debug, Clone)]
pub struct GovernorDecision {
    pub level: PressureLevel,
    pub reconnecting: bool,
    /// Yield pause between units of background work.
    pub scan_delay: Duration,
    /// Pause P4 full-text indexing (and new background body work) while true.
    pub pause_fts: bool,
    pub reason: Option<String>,
}

struct GovernorState {
    level: PressureLevel,
    recovery_streak: u32,
    last_change: Instant,
    storage_latency_ms: f64,
    cached: Option<(Instant, GovernorDecision)>,
}

pub struct ResourceGovernor {
    probe: RwLock<ForegroundProbe>,
    state: Mutex<GovernorState>,
}

impl Default for ResourceGovernor {
    fn default() -> Self {
        Self::new()
    }
}

impl ResourceGovernor {
    pub fn new() -> Self {
        Self {
            probe: RwLock::new(Arc::new(ForegroundSample::default)),
            state: Mutex::new(GovernorState {
                level: PressureLevel::Idle,
                recovery_streak: 0,
                last_change: Instant::now(),
                storage_latency_ms: 0.0,
                cached: None,
            }),
        }
    }

    pub fn set_probe(&self, probe: ForegroundProbe) {
        *self.probe.write().unwrap_or_else(|e| e.into_inner()) = probe;
        self.state.lock().unwrap_or_else(|e| e.into_inner()).cached = None;
    }

    /// Record an observed filesystem/parse operation latency (EWMA) for slow-storage protection.
    pub fn observe_io_latency(&self, elapsed: Duration) {
        let ms = elapsed.as_secs_f64() * 1000.0;
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.storage_latency_ms = if st.storage_latency_ms == 0.0 { ms } else { st.storage_latency_ms * 0.8 + ms * 0.2 };
        st.cached = None;
    }

    /// Smoothed storage latency in milliseconds (used by status/tests).
    pub fn storage_latency_ms(&self) -> f64 {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).storage_latency_ms
    }

    pub fn evaluate(&self) -> GovernorDecision {
        const RECOVERY_STREAK_NEEDED: u32 = 6;
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, decision)) = &st.cached {
            if at.elapsed() < Duration::from_millis(250) {
                return decision.clone();
            }
        }
        let sample = {
            let probe = self.probe.read().unwrap_or_else(|e| e.into_inner()).clone();
            probe()
        };
        let desired = if sample.reconnecting {
            PressureLevel::Heavy
        } else if sample.uplink_rate_bps >= 4 * 1024 * 1024
            || (sample.fs_workers_busy && sample.uplink_rate_bps >= 512 * 1024)
            || (sample.fs_workers_busy && sample.search_inflight)
        {
            PressureLevel::Heavy
        } else if sample.uplink_rate_bps >= 128 * 1024
            || sample.fs_workers_busy
            || sample.search_inflight
        {
            PressureLevel::Light
        } else {
            PressureLevel::Idle
        };

        let _effective = if desired >= st.level {
            st.recovery_streak = 0;
            desired
        } else {
            st.recovery_streak = st.recovery_streak.saturating_add(1);
            if st.recovery_streak >= RECOVERY_STREAK_NEEDED && st.last_change.elapsed() >= Duration::from_secs(2) {
                st.level = desired;
                st.last_change = Instant::now();
                st.recovery_streak = 0;
            }
            st.level
        };
        if desired >= st.level && desired != st.level {
            st.level = desired;
            st.last_change = Instant::now();
        }
        let level = st.level;

        let (scan_delay, pause_fts, reason) = if sample.reconnecting {
            (Duration::from_millis(250), true, Some("Agent reconnecting".to_string()))
        } else if level == PressureLevel::Heavy {
            let reason = if sample.uplink_rate_bps >= 4 * 1024 * 1024 {
                "Yielding to foreground transfers"
            } else {
                "Yielding to foreground activity"
            };
            (Duration::from_millis(150), true, Some(reason.to_string()))
        } else if level == PressureLevel::Light {
            let reason = if sample.uplink_rate_bps >= 128 * 1024 {
                "Foreground network activity"
            } else {
                "Foreground file or search activity"
            };
            (Duration::from_millis(40), false, Some(reason.to_string()))
        } else if st.storage_latency_ms > 500.0 {
            (Duration::from_millis(40), false, Some("Storage latency elevated".to_string()))
        } else {
            (Duration::ZERO, false, None)
        };

        let decision = GovernorDecision { level, reconnecting: sample.reconnecting, scan_delay, pause_fts, reason };
        st.cached = Some((Instant::now(), decision.clone()));
        decision
    }

    pub fn is_throttled(&self) -> bool {
        self.evaluate().scan_delay > Duration::ZERO
    }

    pub fn pause_fts(&self) -> Option<String> {
        let d = self.evaluate();
        if d.pause_fts || d.reconnecting { d.reason.or_else(|| Some("Yielding to foreground".into())) } else { None }
    }
}
// </FILEBOX_SPECIFIC_CODE>
