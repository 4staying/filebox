//! Hub-local browser traffic. History contains only aggregate byte counts.
//! Session keys never leave the process, and cookie rotation preserves totals.
mod history;
pub use history::database_path;
mod meter;

use std::collections::HashMap;
use std::sync::{atomic::Ordering::Relaxed, Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Extension, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::state::{AppState, AuthenticatedSession};
use history::{History, Minute};
use meter::{Counters, Meter, Tab};

fn now_sec() -> i64 {
    chrono::Utc::now().timestamp()
}

#[derive(Clone, Copy, Default, Serialize, PartialEq, Debug)]
struct Bytes {
    file_out: u64,
    file_in: u64,
    web_out: u64,
    web_in: u64,
}

impl Bytes {
    fn add(&mut self, other: Self) {
        self.file_out += other.file_out;
        self.file_in += other.file_in;
        self.web_out += other.web_out;
        self.web_in += other.web_in;
    }

    fn delta(self, earlier: Self) -> Self {
        Self {
            file_out: self.file_out.wrapping_sub(earlier.file_out),
            file_in: self.file_in.wrapping_sub(earlier.file_in),
            web_out: self.web_out.wrapping_sub(earlier.web_out),
            web_in: self.web_in.wrapping_sub(earlier.web_in),
        }
    }

    fn sent(self) -> u64 { self.file_out + self.web_out }
    fn received(self) -> u64 { self.file_in + self.web_in }
}

#[derive(Default, Serialize, Clone, Copy, Debug, PartialEq)]
struct Rate {
    sent_bps: u64,
    received_bps: u64,
}

const RATE_SAMPLES: usize = 5;

// One timeline for all counters. A peer created halfway through the
// window has zero traffic before its first sample, even after idle eviction.
struct Timeline {
    times: [Instant; RATE_SAMPLES],
    next: usize,
}

impl Default for Timeline {
    fn default() -> Self {
        Self { times: [Instant::now(); RATE_SAMPLES], next: 0 }
    }
}

struct Tick {
    now: Instant,
    slot: usize,
    elapsed: f64,
}

impl Timeline {
    fn advance(&mut self, now: Instant) -> Tick {
        let slot = self.next;
        let elapsed = now.duration_since(self.times[slot]).as_secs_f64().max(1.0);
        self.times[slot] = now;
        self.next = (slot + 1) % RATE_SAMPLES;
        Tick { now, slot, elapsed }
    }
}

struct Series {
    counters: Arc<Counters>,
    samples: [Bytes; RATE_SAMPLES],
    rate: Rate,
    last_seen: Instant,
}

impl Default for Series {
    fn default() -> Self {
        Self {
            counters: Arc::default(),
            samples: [Bytes::default(); RATE_SAMPLES],
            rate: Rate::default(),
            last_seen: Instant::now(),
        }
    }
}

impl Series {
    fn tick(&mut self, tick: &Tick) -> Bytes {
        let bytes = self.counters.read();
        let previous = (tick.slot + RATE_SAMPLES - 1) % RATE_SAMPLES;
        let delta = bytes.delta(self.samples[previous]);
        if delta != Bytes::default() || Arc::strong_count(&self.counters) > 1 {
            self.last_seen = tick.now;
        }
        let recent = bytes.delta(self.samples[tick.slot]);
        self.rate = Rate {
            sent_bps: (recent.sent() as f64 / tick.elapsed).round() as u64,
            received_bps: (recent.received() as f64 / tick.elapsed).round() as u64,
        };
        self.samples[tick.slot] = bytes;
        delta
    }
}

struct Browser {
    series: Series,
    username: String,
    browser: &'static str,
    os: &'static str,
    since: u64,
    expires_at: u64,
}

fn identify(ua: &str) -> (&'static str, &'static str) {
    let group = |tokens: &[(&str, &'static str)]| tokens.iter()
        .find_map(|(token, label)| ua.contains(token).then_some(*label));
    let browser = group(&[
        ("Edg/", "Edge"), ("EdgiOS/", "Edge"), ("EdgA/", "Edge"), ("OPR/", "Opera"),
        ("Firefox/", "Firefox"), ("FxiOS/", "Firefox"), ("SamsungBrowser/", "Samsung Internet"),
        ("Chrome/", "Chrome"), ("CriOS/", "Chrome"), ("Safari/", "Safari"),
    ]).unwrap_or("Other");
    let os = group(&[
        ("iPad", "iPadOS"), ("iPhone", "iOS"), ("Android", "Android"),
        ("Windows", "Windows"), ("CrOS", "ChromeOS"), ("Macintosh", "macOS"), ("Linux", "Linux"),
    ]).unwrap_or("Unknown");
    (browser, os)
}

#[derive(Default)]
struct Live {
    timeline: Timeline,
    global: Series,
    browsers: HashMap<String, Browser>,
    agents: HashMap<String, Series>,
}

#[derive(Default)]
pub struct Activity {
    live: Mutex<Live>,
    history: Arc<Mutex<History>>,
}

const MAX_PEERS: usize = 1024;
const DISCONNECT_GRACE: Duration = Duration::from_secs(60);

impl Activity {
    pub fn seen(&self, session: &crate::auth::Session, headers: &HeaderMap) {
        let mut live = self.live.lock().unwrap();
        if let Some(client) = live.browsers.get_mut(&session.principal_id) {
            client.series.last_seen = Instant::now();
            client.expires_at = session.expires_at;
            return;
        }
        if live.browsers.len() >= MAX_PEERS {
            let oldest = live.browsers.iter().min_by_key(|(_, b)| b.series.last_seen).unwrap().0.clone();
            live.browsers.remove(&oldest);
        }
        let ua = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("");
        let (browser, os) = identify(ua);
        live.browsers.insert(session.principal_id.clone(), Browser {
            series: Series::default(), browser, os, username: session.username.clone(),
            since: session.created_at, expires_at: session.expires_at,
        });
    }

    pub fn logout(&self, principal: &str) {
        self.live.lock().unwrap().browsers.remove(principal);
    }

    /// The existing five-second sample includes file responses, forwarded
    /// HTTP bodies and WebSockets. Only Sessions asks for this hint.
    pub(crate) fn recent_download(&self, agent: &str) -> bool {
        self.live.try_lock().map_or(true, |live| {
            live.agents.get(agent).is_some_and(|series| series.rate.sent_bps >= 32 * 1024)
        })
    }

    pub fn tab(&self, principal: &str) -> Option<Tab> {
        let live = self.live.lock().unwrap();
        let counters = live.browsers.get(principal)?.series.counters.clone();
        counters.tabs.fetch_add(1, Relaxed);
        Some(Tab(counters))
    }

    pub fn meter(&self, principal: &str, agent: &str) -> Meter {
        let mut live = self.live.lock().unwrap();
        let agent = if live.agents.len() < MAX_PEERS || live.agents.contains_key(agent) {
            Some(live.agents.entry(agent.to_owned()).or_default().counters.clone())
        } else {
            None
        };
        Meter {
            global: live.global.counters.clone(),
            browser: live.browsers.get(principal).map(|b| b.series.counters.clone()),
            agent,
        }
    }

    fn sample(&self, previous: i64, now: i64, instant: Instant) {
        let bytes = {
            let mut live = self.live.lock().unwrap();
            let tick = live.timeline.advance(instant);
            live.browsers.retain(|_, client| {
                client.series.tick(&tick);
                client.expires_at > now as u64
            });
            live.agents.retain(|_, series| {
                series.tick(&tick);
                tick.now.duration_since(series.last_seen) < DISCONNECT_GRACE
            });
            live.global.tick(&tick)
        };
        let mut history = self.history.lock().unwrap();
        // The second ending at :00 belongs to the minute that just closed.
        let last = if now > previous { now - 1 } else { now };
        let elapsed = (now - previous).clamp(0, 60) as u64;
        let observed_s = elapsed.min((last % 60 + 1) as u64);
        if elapsed > observed_s {
            history.record(last / 60 - 1, Minute { observed_s: elapsed - observed_s, ..Minute::default() });
        }
        history.record(last / 60, Minute { bytes, observed_s });
    }

    #[cfg(test)]
    pub(crate) fn file_bytes_sent(&self) -> u64 {
        self.live.lock().unwrap().global.counters.read().file_out
    }

    pub async fn run(
        self: Arc<Self>,
        path: std::path::PathBuf,
        mut stop: tokio::sync::oneshot::Receiver<()>,
    ) {
        let mut previous = now_sec();
        self.history.lock().unwrap().record(previous / 60, Minute::default());
        let (signal, finished) = history::writer(path, self.history.clone());
        let _ = signal.try_send(());
        let mut timer = tokio::time::interval(Duration::from_secs(1));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        timer.tick().await;
        loop {
            let closing = tokio::select! {
                _ = timer.tick() => false,
                _ = &mut stop => true,
            };
            let now = now_sec();
            self.sample(previous, now, Instant::now());
            if closing { break; }
            if previous / 60 != now / 60 {
                if let Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) = signal.try_send(()) {
                    self.history.lock().unwrap().unavailable = true;
                }
            }
            previous = now;
        }
        drop(signal);
        let _ = finished.await;
    }
}

#[derive(Deserialize)]
pub struct Range {
    hours: Option<i64>,
}

#[derive(Serialize)]
struct BrowserView {
    current: bool,
    browser: &'static str,
    os: &'static str,
    username: String,
    since: u64,
    tabs: u64,
    sent: u64,
    received: u64,
    #[serde(flatten)]
    rate: Rate,
}

pub async fn handler(
    State(state): State<AppState>,
    Extension(session): Extension<AuthenticatedSession>,
    Query(range): Query<Range>,
) -> Response {
    let hours = range.hours.unwrap_or(24);
    if !matches!(hours, 1 | 6 | 24) { return StatusCode::BAD_REQUEST.into_response(); }
    let now = now_sec();
    let minute = (now - 1) / 60;
    let activity = &state.activity;
    let (rate, mut browsers, agents) = {
        let live = activity.live.lock().unwrap();
        let browsers = live.browsers.iter().filter(|(_, b)| {
            b.expires_at > now as u64 && b.series.last_seen.elapsed() < DISCONNECT_GRACE
        }).map(|(id, b)| {
            let total = b.series.counters.read();
            BrowserView {
                current: *id == session.principal_id, browser: b.browser, os: b.os,
                username: b.username.clone(), since: b.since,
                tabs: b.series.counters.tabs.load(Relaxed),
                sent: total.sent(), received: total.received(), rate: b.series.rate,
            }
        }).collect::<Vec<_>>();
        let agents = live.agents.iter().map(|(id, s)| (id.clone(), s.rate)).collect::<HashMap<_, _>>();
        (live.global.rate, browsers, agents)
    };
    browsers.sort_by_key(|b| (!b.current, b.since));
    let (total, buckets, unavailable) = {
        let history = activity.history.lock().unwrap();
        let (total, buckets) = history.snapshot(minute, hours);
        (total, buckets, history.unavailable)
    };
    let uptime = state.inner.read().await.start_time.elapsed().as_secs();
    ([(header::CACHE_CONTROL, "private, no-store")], Json(serde_json::json!({
        "now": now, "uptime_sec": uptime, "rate": rate,
        "sent_24h": total.sent(), "received_24h": total.received(),
        "hours": hours, "start": (minute + 1 - hours * 60) * 60, "buckets": buckets,
        "history_unavailable": unavailable, "browsers": browsers, "agents": agents,
    }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use http_body_util::BodyExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn recent_download_excludes_idle_forward_connections_and_decays() {
        let activity = Activity::default();
        let start = activity.live.lock().unwrap().timeline.times[0];
        let meter = activity.meter("user", "agent");
        assert!(!activity.recent_download("agent"));
        meter.clone().web_response(Body::from(vec![0; 256 * 1024])).collect().await.unwrap();
        for second in 1..=6 {
            activity.sample(second - 1, second, start + Duration::from_secs(second as u64));
            assert_eq!(activity.recent_download("agent"), second <= 5);
            assert!(!activity.recent_download("other"));
        }
    }

    #[tokio::test]
    async fn meters_count_only_consumed_frames_and_live_upgrade_io() {
        let activity = Activity::default();
        let meter = activity.meter("login", "workstation");
        let stream = futures_util::stream::iter([Ok::<_, std::io::Error>("read"), Ok("cancelled")]);
        let mut response = meter.clone().file_response(Response::new(Body::from_stream(stream)));
        assert_eq!(meter.global.read().file_out, 0);
        response.body_mut().frame().await.unwrap().unwrap();
        drop(response);
        meter.clone().upload(Body::from("123")).collect().await.unwrap();
        meter.clone().web_request(Body::from("post")).collect().await.unwrap();
        meter.clone().web_response(Body::from("hello")).collect().await.unwrap();
        let (io, mut peer) = tokio::io::duplex(16);
        let mut ws = meter.clone().upgraded(io);
        peer.write_all(b"ab").await.unwrap();
        ws.read_exact(&mut [0; 2]).await.unwrap();
        ws.write_all(b"xyz").await.unwrap();
        let expected = Bytes { file_out: 4, file_in: 3, web_out: 8, web_in: 6 };
        assert_eq!(meter.global.read(), expected);
        assert_eq!(meter.agent.unwrap().read(), expected);
        activity.sample(119, 120, Instant::now());
        activity.sample(120, 121, Instant::now());
        assert_eq!(activity.history.lock().unwrap().snapshot(2, 1).0, expected);
    }

    #[tokio::test]
    async fn late_and_recreated_peers_share_the_hub_window() {
        let activity = Activity::default();
        let start = activity.live.lock().unwrap().timeline.times[0];
        let sample = |second: u64| {
            activity.sample(second as i64 - 1, second as i64, start + Duration::from_secs(second));
        };
        for second in 1..=6 { sample(second); }
        let session = crate::auth::Session {
            workspace_scope: "scope".into(),
            session_id: "cookie".into(), principal_id: "login".into(), username: "user".into(),
            csrf_token: String::new(), permissions: vec![], created_at: 6, expires_at: 600, ttl_secs: 594,
        };
        activity.seen(&session, &HeaderMap::new());
        for second in [7, 68] {
            assert!(activity.live.lock().unwrap().agents.is_empty());
            let meter = activity.meter("login", "agent");
            meter.clone().upload(Body::from(vec![0; 500])).collect().await.unwrap();
            meter.file_response(Response::new(Body::from(vec![0; 2000])))
                .into_body().collect().await.unwrap();
            for offset in 0..=5 {
                sample(second + offset);
                let live = activity.live.lock().unwrap();
                let expected = if offset < 5 { Rate { sent_bps: 400, received_bps: 100 } }
                    else { Rate::default() };
                assert_eq!(live.global.rate, expected);
                assert_eq!(live.browsers["login"].series.rate, expected);
                assert_eq!(live.agents["agent"].rate, expected);
            }
            for offset in 6..=60 { sample(second + offset); }
        }
        let total = activity.history.lock().unwrap().snapshot(2, 1).0;
        assert_eq!((total.sent(), total.received()), (4000, 1000));
    }

    #[tokio::test]
    async fn rate_uses_rolling_five_seconds() {
        let mut series = Series::default();
        let mut clock = Timeline::default();
        let start = clock.times[0];
        let meter = Meter { global: series.counters.clone(), agent: None, browser: None };
        let mut body = meter.upload(Body::from(vec![1; 500]));
        body.frame().await.unwrap().unwrap();
        for sec in 1..=5 { series.tick(&clock.advance(start + Duration::from_secs(sec))); }
        assert_eq!(series.rate.received_bps, 100);
        series.tick(&clock.advance(start + Duration::from_secs(6)));
        assert_eq!(series.rate.received_bps, 0);
    }
}
