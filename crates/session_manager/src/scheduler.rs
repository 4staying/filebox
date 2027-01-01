// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox session scan task scheduler.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Single-flight metadata scan task manager with bounded background threads, per-provider
//! watchdog isolation, cooperative pause/resume/cancel/skip/retry, in-memory status snapshots
//! and paged catalog reads. Status/cancel/page entry points never touch NFS or SQLite.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock, RwLock, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use filebox_protocol::session_manager::{
    DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, ProviderScanProgress, SessionCacheInfo, SessionMeta,
    SessionPage, SessionProviderStatus, SessionScanPhase, SessionScanSnapshot, SessionScanState,
};

use crate::catalog::{CatalogRecord, CatalogStore, FingerprintMap, PARSE_VERSION};
use crate::filebox_hooks::{self, HookContext};
use crate::fs_probe;
use crate::governor::{GovernorDecision, PressureLevel, ResourceGovernor};
use crate::session_manager::providers::utils::ScanStatus;
use crate::session_manager::search;
use crate::storage::SessionManagerStorage;
use crate::sync_utils::MutexExt;

pub const BG_POOL_THREADS: usize = 8;
const MAX_BG_IN_FLIGHT_JOBS: usize = 6;
const MAX_CONCURRENT_PROVIDERS: usize = 2;
const EVENT_CHANNEL_CAP: usize = 64;
const WRITE_BATCH_SIZE: usize = 100;
const FLUSH_INTERVAL: Duration = Duration::from_millis(250);
const SNAPSHOT_INTERVAL: Duration = Duration::from_millis(200);
const COMMAND_QUEUE_CAP: usize = 64;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn env_off(key: &str) -> bool {
    std::env::var(key)
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "off" | "false" | "no" | "disabled"))
        .unwrap_or(false)
}

/// Background metadata scan kill switch. File preview / direct transcript browsing is never affected.
pub fn background_scan_enabled() -> bool {
    !env_off("FILEBOX_AGENT_SESSIONS") && !env_off("FILEBOX_AGENT_SESSIONS_SCAN")
}

pub type ProviderScannerFn =
    Arc<dyn Fn(&mut ScanStatus) -> Vec<crate::session_manager::SessionMeta> + Send + Sync>;

#[derive(Debug, Clone, Copy)]
pub struct ScanTimings {
    pub slow_after: Duration,
    pub waiting_storage_after: Duration,
    pub quarantine_after: Duration,
    pub tick: Duration,
}

impl Default for ScanTimings {
    fn default() -> Self {
        Self {
            slow_after: Duration::from_secs(8),
            waiting_storage_after: Duration::from_secs(30),
            quarantine_after: Duration::from_secs(60),
            tick: Duration::from_millis(50),
        }
    }
}

pub struct ProviderRun {
    /// Unique monotonic dispatch token; also stored as catalog scan_generation so stale
    /// events from superseded retries are rejected by generation mismatch.
    pub provider_id: String,
    pub generation: u64,
    pub cancelled: AtomicBool,
    pub skipped: AtomicBool,
    pub quarantined: AtomicBool,
    pub discovered: AtomicUsize,
    pub total_files: AtomicUsize,
    pub has_exact_total: AtomicBool,
    pub processed_files: AtomicUsize,
    pub unchanged_files: AtomicUsize,
    pub failed_files: AtomicUsize,
    pub valid_metas_count: AtomicUsize,
    pub last_progress_ms: AtomicI64,
    pub last_progress_instant: Mutex<Instant>,
    pub incomplete: AtomicBool,
    pub finished: AtomicBool,
    pub panicked: AtomicBool,
    pub streamed: AtomicBool,
    pub error: Mutex<Option<String>>,
    pub started_at_ms: i64,
    pub thread_done: AtomicBool,
}

impl ProviderRun {
    fn new(provider_id: String, generation: u64) -> Arc<Self> {
        Arc::new(Self {
            provider_id,
            generation,
            cancelled: AtomicBool::new(false),
            skipped: AtomicBool::new(false),
            quarantined: AtomicBool::new(false),
            discovered: AtomicUsize::new(0),
            total_files: AtomicUsize::new(0),
            has_exact_total: AtomicBool::new(false),
            processed_files: AtomicUsize::new(0),
            unchanged_files: AtomicUsize::new(0),
            failed_files: AtomicUsize::new(0),
            valid_metas_count: AtomicUsize::new(0),
            last_progress_ms: AtomicI64::new(now_ms()),
            last_progress_instant: Mutex::new(Instant::now()),
            incomplete: AtomicBool::new(false),
            finished: AtomicBool::new(false),
            panicked: AtomicBool::new(false),
            streamed: AtomicBool::new(false),
            error: Mutex::new(None),
            started_at_ms: now_ms(),
            thread_done: AtomicBool::new(false),
        })
    }

    pub fn is_aborted(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
            || self.skipped.load(Ordering::Relaxed)
            || self.quarantined.load(Ordering::Relaxed)
    }
}

pub enum WorkerEvent {
    Sessions { generation: u64, provider_id: String, items: Vec<(SessionMeta, u64, Option<i64>)> },
}

type Job = Box<dyn FnOnce() + Send + 'static>;

struct PoolQueue {
    queue: VecDeque<Job>,
    stopping: bool,
}

struct BgPool {
    shared: Mutex<PoolQueue>,
    cond: Condvar,
    in_flight: AtomicUsize,
    started: OnceLock<()>,
}

impl BgPool {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            shared: Mutex::new(PoolQueue { queue: VecDeque::new(), stopping: false }),
            cond: Condvar::new(),
            in_flight: AtomicUsize::new(0),
            started: OnceLock::new(),
        })
    }

    fn ensure_started(self: &Arc<Self>) {
        self.started.get_or_init(|| {
            for i in 0..BG_POOL_THREADS {
                let weak: Weak<BgPool> = Arc::downgrade(self);
                let spawn = std::thread::Builder::new()
                    .name(format!("session-bg-io-{i}"))
                    .spawn(move || {
                        loop {
                            let pool = {
                                let p = weak.upgrade();
                                let Some(p) = p else { return; };
                                p
                            };
                            let job = {
                                let mut guard = pool.shared.lock().unwrap_or_else(|e| e.into_inner());
                                loop {
                                    if guard.stopping { return; }
                                    if let Some(job) = guard.queue.pop_front() {
                                        pool.in_flight.fetch_add(1, Ordering::Relaxed);
                                        break job;
                                    }
                                    let (g, _) = pool.cond.wait_timeout(guard, Duration::from_millis(500))
                                        .unwrap_or_else(|e| e.into_inner());
                                    guard = g;
                                }
                            };
                            job();
                            pool.in_flight.fetch_sub(1, Ordering::Relaxed);
                            drop(pool);
                        }
                    });
                if let Err(e) = spawn {
                    log::warn!("Failed to spawn session background worker: {e}");
                }
            }
        });
    }

    fn enqueue<F: FnOnce() + Send + 'static>(self: &Arc<Self>, job: F) -> bool {
        self.ensure_started();
        let mut guard = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        if guard.stopping || guard.queue.len() >= 128 { return false; }
        guard.queue.push_back(Box::new(job));
        drop(guard);
        self.cond.notify_one();
        true
    }
}

enum Command {
    Start { provider_ids: Option<Vec<String>>, force: bool, reply: mpsc::SyncSender<SessionScanSnapshot> },
    Retry { provider_id: String },
    Clear { reply: mpsc::SyncSender<Result<(), String>> },
}

struct SharedControl {
    paused: Arc<AtomicBool>,
    cancel_requested: AtomicBool,
    clearing_cache: AtomicBool,
    catalog_load_started: AtomicBool,
    active_runs: Mutex<BTreeMap<String, Arc<ProviderRun>>>,
    skip_directives: Mutex<HashSet<String>>,
    network_filesystem: AtomicBool,
    network_fs_checked: AtomicBool,
    snapshot: RwLock<Arc<SessionScanSnapshot>>,
}

pub struct SessionTaskScheduler {
    storage: SessionManagerStorage,
    catalog: Arc<CatalogStore>,
    governor: Arc<ResourceGovernor>,
    pool: Arc<BgPool>,
    scanners: Vec<(String, ProviderScannerFn)>,
    timings: ScanTimings,
    generation_counter: AtomicU64,
    next_task_seq: AtomicU64,
    control: Arc<SharedControl>,
    cmd_tx: mpsc::SyncSender<Command>,
    cmd_rx: Mutex<Option<mpsc::Receiver<Command>>>,
    coordinator_started: OnceLock<()>,
    clear_lock: Mutex<()>,
    provider_jobs_running: AtomicUsize,
}

fn default_scanners() -> Vec<(String, ProviderScannerFn)> {
    crate::session_manager::scanners()
        .into_iter()
        .map(|(id, f)| (id.to_string(), Arc::new(move |st: &mut ScanStatus| f(st)) as ProviderScannerFn))
        .collect()
}

fn initial_snapshot() -> SessionScanSnapshot {
    SessionScanSnapshot {
        task_id: String::new(),
        generation: 0,
        revision: 0,
        phase: SessionScanPhase::Idle,
        state: SessionScanState::Idle,
        discovered: 0,
        total: None,
        processed: 0,
        indexed: 0,
        unchanged: 0,
        skipped: 0,
        failed: 0,
        indexed_messages: 0,
        current_provider: None,
        providers: Vec::new(),
        started_at: None,
        last_progress_at: None,
        completed_at: None,
        estimated_remaining_secs: None,
        rate_per_sec: None,
        throttle_reason: None,
        index_bytes: 0,
        error: None,
        cache_state: "empty".into(),
        cache_updated_at: None,
        parse_version: PARSE_VERSION,
        no_progress_ms: 0,
        lingering_workers: 0,
    }
}

fn publish_snapshot(control: &SharedControl, mut snap: SessionScanSnapshot) -> SessionScanSnapshot {
    let mut guard = control.snapshot.write().unwrap_or_else(|e| e.into_inner());
    snap.revision = guard.revision.saturating_add(1);
    *guard = Arc::new(snap.clone());
    snap
}

impl SessionTaskScheduler {
    pub fn new(data_dir: PathBuf) -> Arc<Self> {
        Self::with_options(data_dir, None, ScanTimings::default(), None)
    }

    pub fn with_governor(data_dir: PathBuf, governor: Arc<ResourceGovernor>) -> Arc<Self> {
        Self::with_options(data_dir, None, ScanTimings::default(), Some(governor))
    }

    pub fn with_options(
        data_dir: PathBuf,
        scanners: Option<Vec<(String, ProviderScannerFn)>>,
        timings: ScanTimings,
        governor: Option<Arc<ResourceGovernor>>,
    ) -> Arc<Self> {
        Self::with_storage(SessionManagerStorage::new(data_dir), scanners, timings, governor)
    }

    pub fn with_storage(
        storage: SessionManagerStorage,
        scanners: Option<Vec<(String, ProviderScannerFn)>>,
        timings: ScanTimings,
        governor: Option<Arc<ResourceGovernor>>,
    ) -> Arc<Self> {
        let catalog = Arc::new(CatalogStore::new(
            storage.catalog_path(),
            crate::catalog::DEFAULT_MIRROR_BUDGET_BYTES,
        ));
        let (cmd_tx, cmd_rx) = mpsc::sync_channel(COMMAND_QUEUE_CAP);
        Arc::new(Self {
            storage,
            catalog,
            governor: governor.unwrap_or_else(|| Arc::new(ResourceGovernor::new())),
            pool: BgPool::new(),
            scanners: scanners.unwrap_or_else(default_scanners),
            timings,
            generation_counter: AtomicU64::new(0),
            next_task_seq: AtomicU64::new(1),
            control: Arc::new(SharedControl {
                paused: Arc::new(AtomicBool::new(false)),
                cancel_requested: AtomicBool::new(false),
                clearing_cache: AtomicBool::new(false),
                catalog_load_started: AtomicBool::new(false),
                active_runs: Mutex::new(BTreeMap::new()),
                skip_directives: Mutex::new(HashSet::new()),
                network_filesystem: AtomicBool::new(false),
                network_fs_checked: AtomicBool::new(false),
                snapshot: RwLock::new(Arc::new(initial_snapshot())),
            }),
            cmd_tx,
            cmd_rx: Mutex::new(Some(cmd_rx)),
            coordinator_started: OnceLock::new(),
            clear_lock: Mutex::new(()),
            provider_jobs_running: AtomicUsize::new(0),
        })
        .register_fts_context_self()
    }

    fn register_fts_context_self(self: Arc<Self>) -> Arc<Self> {
        let catalog = self.catalog.clone();
        search::set_sync_context(
            Some(Arc::new(move || (catalog.source_paths(), catalog.complete_providers()))),
            Some(self.governor.clone()),
        );
        self
    }

    pub fn governor(&self) -> Arc<ResourceGovernor> { self.governor.clone() }

    pub fn set_foreground_probe(&self, probe: crate::governor::ForegroundProbe) {
        self.governor.set_probe(probe);
    }

    /// Kick off asynchronous catalog load on the background pool (never on caller thread).
    pub fn trigger_catalog_load(self: &Arc<Self>) {
        if self.control.catalog_load_started.swap(true, Ordering::Relaxed) {
            return;
        }
        let catalog = self.catalog.clone();
        let control = self.control.clone();
        let enqueued = self.pool.enqueue(move || {
            search::refresh_idle_index_bytes();
            let _ = catalog.load_once();
            if !control.network_fs_checked.swap(true, Ordering::Relaxed) {
                let dir = catalog.db_path().parent().map(PathBuf::from).unwrap_or_default();
                let info = fs_probe::inspect_path(&dir);
                control.network_filesystem.store(info.is_network, Ordering::Relaxed);
            }
            let mut guard = control.snapshot.write().unwrap_or_else(|e| e.into_inner());
            if guard.state == SessionScanState::Idle {
                let mut snap = (**guard).clone();
                snap.indexed = catalog.count();
                snap.cache_updated_at = catalog.last_updated_at();
                let storage_kind = catalog.storage_status().0;
                snap.cache_state = if storage_kind == "memory" || !catalog.is_persistent() {
                    "memory_only".into()
                } else if snap.indexed > 0 {
                    "cached_unverified".into()
                } else {
                    "empty".into()
                };
                snap.revision = guard.revision.saturating_add(1);
                *guard = Arc::new(snap);
            }
        });
        if !enqueued {
            self.control.catalog_load_started.store(false, Ordering::Relaxed);
        }
    }

    fn ensure_coordinator(self: &Arc<Self>) {
        self.coordinator_started.get_or_init(|| {
            let mut rx_slot = self.cmd_rx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(rx) = rx_slot.take() {
                let weak: Weak<Self> = Arc::downgrade(self);
                if let Err(e) = std::thread::Builder::new()
                    .name("session-scan-coordinator".into())
                    .spawn(move || coordinator_main(weak, rx))
                {
                    log::warn!("Failed to spawn session scan coordinator: {e}");
                }
            }
        });
    }

    fn is_known_provider(&self, id: &str) -> bool {
        self.scanners.iter().any(|(k, _)| k == id)
    }

    fn is_provider_enabled(&self, provider_id: &str) -> bool {
        // Custom test scanners run unconditionally; default 19-provider registry respects upstream config.
        if self.scanners.len() == 19 {
            crate::session_manager::provider_enabled(provider_id)
        } else {
            true
        }
    }

    pub fn status_snapshot(self: &Arc<Self>) -> SessionScanSnapshot {
        self.trigger_catalog_load();
        let mut snap = (**self.control.snapshot.read().unwrap_or_else(|e| e.into_inner())).clone();
        if snap.state == SessionScanState::Idle {
            let (storage_kind, _) = self.catalog.storage_status();
            if storage_kind == "memory" || !self.catalog.is_persistent() {
                snap.cache_state = "memory_only".into();
            } else if self.catalog.count() > 0 && snap.cache_state == "empty" {
                snap.cache_state = "cached_unverified".into();
            }
            snap.indexed = self.catalog.count();
        }
        if !matches!(snap.state, SessionScanState::Scanning | SessionScanState::Discovering | SessionScanState::Indexing
            | SessionScanState::Preparing | SessionScanState::Throttled | SessionScanState::WaitingStorage | SessionScanState::Paused) {
            snap.lingering_workers = if matches!(snap.state, SessionScanState::Idle) { 0 } else { self.provider_jobs_running.load(Ordering::Relaxed) };
        }
        snap
    }

    pub fn list_page(self: &Arc<Self>, offset: Option<usize>, limit: Option<usize>, provider_ids: Option<Vec<String>>) -> SessionPage {
        self.trigger_catalog_load();
        let limit = limit.unwrap_or(DEFAULT_PAGE_LIMIT).clamp(1, MAX_PAGE_LIMIT);
        let offset = offset.unwrap_or(0).min(10_000_000);
        let ids_ref = provider_ids.as_deref().filter(|ids| !ids.is_empty());
        let (sessions, total) = self.catalog.page_from_memory(offset, limit, ids_ref);
        let next_offset = offset.saturating_add(sessions.len()).min(total);
        let has_more = next_offset < total;
        let snap = self.control.snapshot.read().unwrap_or_else(|e| e.into_inner()).clone();
        let (storage_kind, _) = self.catalog.storage_status();
        SessionPage {
            sessions,
            next_offset,
            total,
            has_more,
            generation: snap.generation,
            revision: snap.revision,
            cache_state: snap.cache_state.clone(),
            cache_updated_at: self.catalog.last_updated_at(),
        }
        .tap_cache_state(&storage_kind, self.catalog.is_persistent())
    }

    pub fn start_scan(self: &Arc<Self>, provider_ids: Option<Vec<String>>, force: bool) -> SessionScanSnapshot {
        self.ensure_coordinator();
        self.trigger_catalog_load();
        if !background_scan_enabled() {
            let mut snap = self.status_snapshot();
            snap.error = Some("Session scanning is disabled by administrator setting.".into());
            snap.state = SessionScanState::Failed;
            return snap;
        }
        let (tx, rx) = mpsc::sync_channel(1);
        if self.cmd_tx.try_send(Command::Start { provider_ids, force, reply: tx }).is_err() {
            return self.status_snapshot();
        }
        rx.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| self.status_snapshot())
    }

    pub fn pause(self: &Arc<Self>) -> SessionScanSnapshot {
        self.control.paused.store(true, Ordering::Relaxed);
        let mut snap = (**self.control.snapshot.read().unwrap_or_else(|e| e.into_inner())).clone();
        if matches!(snap.state, SessionScanState::Scanning | SessionScanState::Discovering | SessionScanState::Indexing
            | SessionScanState::Preparing | SessionScanState::Throttled | SessionScanState::WaitingStorage) {
            snap.state = SessionScanState::Paused;
            snap.throttle_reason = Some("Paused by user".into());
            snap.no_progress_ms = 0;
            snap.rate_per_sec = None;
            snap.estimated_remaining_secs = None;
            return publish_snapshot(&self.control, snap);
        }
        snap
    }

    pub fn resume(self: &Arc<Self>) -> SessionScanSnapshot {
        self.control.paused.store(false, Ordering::Relaxed);
        let mut snap = (**self.control.snapshot.read().unwrap_or_else(|e| e.into_inner())).clone();
        if snap.state == SessionScanState::Paused {
            snap.state = if snap.phase == SessionScanPhase::Discovering || snap.phase == SessionScanPhase::Preparing {
                SessionScanState::Discovering
            } else {
                SessionScanState::Scanning
            };
            snap.throttle_reason = None;
            snap.no_progress_ms = 0;
            return publish_snapshot(&self.control, snap);
        }
        snap
    }

    pub fn cancel(self: &Arc<Self>) -> SessionScanSnapshot {
        let current = (**self.control.snapshot.read().unwrap_or_else(|e| e.into_inner())).clone();
        if current.state == SessionScanState::Cancelling {
            return current;
        }
        let cancellable = matches!(current.state, SessionScanState::Scanning | SessionScanState::Discovering
            | SessionScanState::Indexing | SessionScanState::Preparing | SessionScanState::Throttled
            | SessionScanState::WaitingStorage | SessionScanState::Paused);
        if !cancellable {
            // Never leave a sticky cancel flag on an idle/finished task.
            return current;
        }
        self.control.cancel_requested.store(true, Ordering::Relaxed);
        {
            let runs = self.control.active_runs.lock_recover();
            for run in runs.values() {
                run.cancelled.store(true, Ordering::Relaxed);
            }
        }
        let mut snap = current;
        snap.state = SessionScanState::Cancelling;
        snap.no_progress_ms = 0;
        snap.rate_per_sec = None;
        snap.estimated_remaining_secs = None;
        publish_snapshot(&self.control, snap)
    }

    pub fn retry_provider(self: &Arc<Self>, provider_id: &str) -> SessionScanSnapshot {
        if !self.is_known_provider(provider_id) {
            let mut snap = self.status_snapshot();
            snap.error = Some(format!("Unknown provider: {provider_id}"));
            return snap;
        }
        self.control.skip_directives.lock_recover().remove(provider_id);
        self.ensure_coordinator();
        self.trigger_catalog_load();
        if self.cmd_tx.try_send(Command::Retry { provider_id: provider_id.to_string() }).is_err() {
            return self.status_snapshot();
        }
        let mut snap = (**self.control.snapshot.read().unwrap_or_else(|e| e.into_inner())).clone();
        if let Some(p) = snap.providers.iter_mut().find(|p| p.provider_id == provider_id) {
            p.status = SessionProviderStatus::Waiting;
            p.error = None;
        }
        publish_snapshot(&self.control, snap)
    }

    pub fn skip_provider(self: &Arc<Self>, provider_id: &str) -> SessionScanSnapshot {
        self.control.skip_directives.lock_recover().insert(provider_id.to_string());
        {
            let runs = self.control.active_runs.lock_recover();
            if let Some(run) = runs.get(provider_id) {
                run.skipped.store(true, Ordering::Relaxed);
            }
        }
        let mut snap = (**self.control.snapshot.read().unwrap_or_else(|e| e.into_inner())).clone();
        if let Some(p) = snap.providers.iter_mut().find(|p| p.provider_id == provider_id) {
            p.status = SessionProviderStatus::Skipped;
        }
        publish_snapshot(&self.control, snap)
    }

    pub fn cache_info(self: &Arc<Self>) -> SessionCacheInfo {
        self.trigger_catalog_load();
        let (storage_kind, warning) = self.catalog.storage_status();
        let dir = self.storage.cache_dir();
        let dir_str = dir.to_string_lossy().to_string();
        let network_fs = self.control.network_filesystem.load(Ordering::Relaxed);
        let fts = search::detailed_status();
        SessionCacheInfo {
            catalog_bytes: self.catalog.catalog_bytes(),
            index_bytes: search::current_index_bytes(),
            catalog_sessions: self.catalog.count(),
            indexed_sources: fts.indexed_sources.unwrap_or(0),
            last_updated_at: self.catalog.last_updated_at(),
            catalog_storage: storage_kind,
            cache_dir: dir_str,
            network_filesystem: network_fs,
            storage_warning: warning,
            scan_enabled: background_scan_enabled(),
            fts_enabled: search::fts_index_enabled_env() && search::enabled(),
        }
    }

    /// Clears only Filebox's own cache files (catalog + FTS). Never touches AI session sources.
    pub fn clear_cache(self: &Arc<Self>) -> Result<(), String> {
        let _clear_guard = self.clear_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_coordinator();
        self.control.clearing_cache.store(true, Ordering::Relaxed);
        let (tx, rx) = mpsc::sync_channel(1);
        if self.cmd_tx.try_send(Command::Clear { reply: tx }).is_err() {
            self.control.clearing_cache.store(false, Ordering::Relaxed);
            return Err("Session coordinator unavailable; local cache not cleared".into());
        }
        match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(res) => res,
            Err(_) => {
                self.control.clearing_cache.store(false, Ordering::Relaxed);
                Err("Local cache clear timed out".into())
            }
        }
    }
}

trait PageCacheStateExt {
    fn tap_cache_state(self, storage_kind: &str, persistent: bool) -> Self;
}

impl PageCacheStateExt for SessionPage {
    fn tap_cache_state(mut self, storage_kind: &str, persistent: bool) -> Self {
        if storage_kind == "memory" || !persistent {
            self.cache_state = "memory_only".into();
        }
        self
    }
}

struct RunCoordinator {
    running: bool,
    task_id: String,
    generation: u64,
    started_at: Option<i64>,
    completed_at: Option<i64>,
    target_providers: Vec<String>,
    pending_queue: VecDeque<String>,
    runs: BTreeMap<String, Arc<ProviderRun>>,
    clean_finished: BTreeSet<String>,
    finished_pruned_tokens: HashSet<u64>,
    last_catalog_commit: Instant,
    last_snapshot_publish: Instant,
    progress_samples: VecDeque<(Instant, usize)>,
    rate_per_sec: Option<f64>,
    cache_state_base: String,
    warnings: Vec<String>,
    commit_error: Option<String>,
    failed_prune_tokens: HashSet<u64>,
    accept_events: bool,
    paused_since: Option<Instant>,
}

impl RunCoordinator {
    fn new() -> Self {
        Self {
            running: false,
            task_id: String::new(),
            generation: 0,
            started_at: None,
            completed_at: None,
            target_providers: Vec::new(),
            pending_queue: VecDeque::new(),
            runs: BTreeMap::new(),
            clean_finished: BTreeSet::new(),
            finished_pruned_tokens: HashSet::new(),
            last_catalog_commit: Instant::now(),
            last_snapshot_publish: Instant::now() - SNAPSHOT_INTERVAL,
            progress_samples: VecDeque::new(),
            rate_per_sec: None,
            cache_state_base: "empty".into(),
            warnings: Vec::new(),
            commit_error: None,
            failed_prune_tokens: HashSet::new(),
            accept_events: false,
            paused_since: None,
        }
    }
}

fn coordinator_main(scheduler_weak: Weak<SessionTaskScheduler>, cmd_rx: mpsc::Receiver<Command>) {
    let (event_tx, event_rx) = mpsc::sync_channel::<WorkerEvent>(EVENT_CHANNEL_CAP);
    let mut coord = RunCoordinator::new();
    let mut fingerprints: Arc<FingerprintMap> = Arc::new(FingerprintMap::new());
    let mut carry_batches: BTreeMap<u64, Vec<CatalogRecord>> = BTreeMap::new();

    loop {
        let Some(sched) = scheduler_weak.upgrade() else { break; };
        let tick = sched.timings.tick.min(Duration::from_millis(100));

        loop {
            match cmd_rx.try_recv() {
                Ok(cmd) => handle_command(&sched, cmd, &mut coord, &mut fingerprints, &event_tx, &mut carry_batches, &event_rx),
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => return,
            }
        }

        drain_worker_events(&sched, &coord, &event_rx, &mut carry_batches);
        let buffered_rows: usize = carry_batches.values().map(Vec::len).sum();
        let all_quiescent = coord.pending_queue.is_empty()
            && coord.runs.values().all(|r| r.finished.load(Ordering::Relaxed) || r.is_aborted());
        // Progressive commit: flush small bounded batches as rows arrive or every 250ms,
        // never waiting for the whole run. Always flush before any prune decision.
        if !carry_batches.is_empty()
            && (sched.control.cancel_requested.load(Ordering::Relaxed)
                || all_quiescent
                || coord.last_catalog_commit.elapsed() >= FLUSH_INTERVAL
                || buffered_rows >= WRITE_BATCH_SIZE * 4)
        {
            flush_all_carried(&sched, &mut coord, &mut carry_batches);
        }

        if coord.running {
            run_coordinator_step(&sched, &mut coord, fingerprints.clone(), &event_tx, &event_rx, &mut carry_batches);
        }

        drop(sched);
        std::thread::sleep(tick);
    }
}

fn drain_worker_events(
    sched: &SessionTaskScheduler,
    coord: &RunCoordinator,
    event_rx: &mpsc::Receiver<WorkerEvent>,
    carry_batches: &mut BTreeMap<u64, Vec<CatalogRecord>>,
) {
    loop {
        match event_rx.try_recv() {
            Ok(WorkerEvent::Sessions { generation, provider_id, items }) => {
                if !coord.accept_events || sched.control.clearing_cache.load(Ordering::Relaxed) {
                    continue;
                }
                if coord.runs.get(&provider_id).map(|r| r.generation) != Some(generation) {
                    continue;
                }
                let entry = carry_batches.entry(generation).or_default();
                for (meta, size, mtime_ns) in items {
                    if meta.provider_id != provider_id { continue; }
                    entry.push(CatalogRecord {
                        meta,
                        source_size: size,
                        source_mtime_ns: mtime_ns,
                        index_state: "valid".into(),
                        error_state: None,
                    });
                }
            }
            Err(mpsc::TryRecvError::Empty) => break,
            Err(mpsc::TryRecvError::Disconnected) => break,
        }
    }
}

fn flush_all_carried(sched: &SessionTaskScheduler, coord: &mut RunCoordinator, carry_batches: &mut BTreeMap<u64, Vec<CatalogRecord>>) {
    let tokens: Vec<u64> = carry_batches.keys().copied().collect();
    let mut any_flushed = false;
    for token in tokens {
        if let Some(mut pending) = carry_batches.remove(&token) {
            if pending.is_empty() { continue; }
            any_flushed = true;
            flush_catalog_batch(sched, token, &mut pending, coord);
        }
    }
    if any_flushed {
        coord.last_catalog_commit = Instant::now();
    }
}

fn flush_catalog_batch(
    sched: &SessionTaskScheduler,
    scan_generation: u64,
    batch: &mut Vec<CatalogRecord>,
    coord: &mut RunCoordinator,
) {
    if batch.is_empty() { return; }
    if sched.control.clearing_cache.load(Ordering::Relaxed) {
        batch.clear();
        return;
    }
    let slice = std::mem::take(batch);
    for chunk in slice.chunks(WRITE_BATCH_SIZE) {
        let res = catch_unwind(AssertUnwindSafe(|| sched.catalog.upsert_batch(scan_generation, chunk)));
        match res {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => {
                coord.commit_error = Some(e);
                coord.failed_prune_tokens.insert(scan_generation);
            }
            Err(_) => {
                coord.commit_error = Some("Metadata catalog write failed; continuing in bounded memory.".into());
                coord.failed_prune_tokens.insert(scan_generation);
            }
        }
    }
}

fn handle_command(
    sched: &Arc<SessionTaskScheduler>,
    cmd: Command,
    coord: &mut RunCoordinator,
    fingerprints: &mut Arc<FingerprintMap>,
    _event_tx: &mpsc::SyncSender<WorkerEvent>,
    carry_batches: &mut BTreeMap<u64, Vec<CatalogRecord>>,
    event_rx: &mpsc::Receiver<WorkerEvent>,
) {
    match cmd {
        Command::Start { provider_ids, force, reply } => {
            let known: Vec<String> = sched.scanners.iter().map(|(k, _)| k.clone()).collect();
            let selected: Vec<String> = match provider_ids.filter(|ids| !ids.is_empty()) {
                Some(ids) => known.iter().filter(|k| ids.iter().any(|want| want == *k)).cloned().collect(),
                None => known,
            };
            if coord.running && !sched.control.cancel_requested.load(Ordering::Relaxed) && !force {
                for id in &selected {
                    if !coord.target_providers.contains(id) {
                        coord.target_providers.push(id.clone());
                        coord.pending_queue.push_back(id.clone());
                    }
                }
                let snap = build_snapshot(sched, coord, false, None, None);
                publish_snapshot(&sched.control, snap.clone());
                let _ = reply.try_send(snap);
                return;
            }
            begin_new_run(sched, coord, fingerprints, selected, force);
            let snap = build_snapshot(sched, coord, false, None, None);
            publish_snapshot(&sched.control, snap.clone());
            let _ = reply.try_send(snap);
        }
        Command::Retry { provider_id } => {
            sched.control.skip_directives.lock_recover().remove(&provider_id);
            if coord.running {
                // Mark old run cancelled (aborts hooks early) and queue fresh dispatch with a new token.
                // Dispatch loop waits for old thread_done before launching the same provider again.
                if let Some(old) = coord.runs.get(&provider_id) {
                    if !old.thread_done.load(Ordering::Relaxed) {
                        old.cancelled.store(true, Ordering::Relaxed);
                    }
                }
                if !coord.target_providers.contains(&provider_id) {
                    coord.target_providers.push(provider_id.clone());
                }
                if !coord.pending_queue.contains(&provider_id) {
                    coord.pending_queue.push_front(provider_id.clone());
                }
                coord.clean_finished.remove(&provider_id);
                let mut snap = build_snapshot(sched, coord, true, None, None);
                if let Some(p) = snap.providers.iter_mut().find(|p| p.provider_id == provider_id) {
                    p.status = SessionProviderStatus::Waiting;
                }
                snap.state = SessionScanState::Scanning;
                publish_snapshot(&sched.control, snap);
            } else {
                begin_new_run(sched, coord, fingerprints, vec![provider_id], false);
                let snap = build_snapshot(sched, coord, false, None, None);
                publish_snapshot(&sched.control, snap);
            }
        }
        Command::Clear { reply } => {
            // Runs exclusively on the coordinator thread: no flush or prune can interleave with clear.
            let result = catch_unwind(AssertUnwindSafe(|| {
                coord.accept_events = false;
                coord.running = false;
                coord.pending_queue.clear();
                carry_batches.clear();
                // Drain & discard queued worker events (accept_events is false so they are dropped).
                drain_worker_events(sched, coord, event_rx, carry_batches);
                for run in coord.runs.values() {
                    run.cancelled.store(true, Ordering::Relaxed);
                }
                sched.control.active_runs.lock_recover().clear();
                coord.runs.clear();
                coord.target_providers.clear();
                coord.clean_finished.clear();
                coord.finished_pruned_tokens.clear();
                coord.failed_prune_tokens.clear();
                coord.commit_error = None;
                coord.warnings.clear();
                sched.control.cancel_requested.store(false, Ordering::Relaxed);
                sched.control.paused.store(false, Ordering::Relaxed);

                let cat_res = sched.catalog.clear();
                let fts_res = search::clear();
                let mut snap = initial_snapshot();
                snap.state = SessionScanState::Idle;
                snap.phase = SessionScanPhase::Idle;
                snap.cache_state = if sched.catalog.is_persistent() { "empty".into() } else { "memory_only".into() };
                snap.cache_updated_at = None;
                snap.index_bytes = search::current_index_bytes();
                let res = cat_res.map_err(|e| format!("Metadata cache clear failed: {e}")).and(fts_res);
                if let Err(ref e) = res {
                    snap.error = Some(e.clone());
                }
                publish_snapshot(&sched.control, snap);
                res
            }));
            sched.control.clearing_cache.store(false, Ordering::Relaxed);
            let reply_val = match result {
                Ok(r) => r,
                Err(_) => Err("Local cache clear panicked internally; scan scheduler kept running".into()),
            };
            let _ = reply.send(reply_val);
        }
    }
}

fn begin_new_run(
    sched: &Arc<SessionTaskScheduler>,
    coord: &mut RunCoordinator,
    fingerprints: &mut Arc<FingerprintMap>,
    selected: Vec<String>,
    force: bool,
) {
    for old in coord.runs.values() {
        if !old.thread_done.load(Ordering::Relaxed) {
            old.cancelled.store(true, Ordering::Relaxed);
        }
    }
    let generation = sched.next_token();
    sched.control.cancel_requested.store(false, Ordering::Relaxed);
    sched.control.paused.store(false, Ordering::Relaxed);
    sched.control.skip_directives.lock_recover().clear();
    let seq = sched.next_task_seq.fetch_add(1, Ordering::Relaxed);
    coord.running = true;
    coord.task_id = format!("scan-{}-{seq}", uuid::Uuid::new_v4().simple());
    coord.generation = generation;
    coord.started_at = Some(now_ms());
    coord.completed_at = None;
    coord.runs.clear();
    coord.clean_finished.clear();
    coord.finished_pruned_tokens.clear();
    coord.failed_prune_tokens.clear();
    coord.warnings.clear();
    coord.commit_error = None;
    coord.target_providers = selected;
    coord.pending_queue = coord.target_providers.iter().cloned().collect();
    coord.progress_samples.clear();
    coord.rate_per_sec = None;
    coord.last_catalog_commit = Instant::now();
    coord.last_snapshot_publish = Instant::now() - SNAPSHOT_INTERVAL;
    coord.accept_events = true;
    coord.paused_since = None;

    sched.trigger_catalog_load();
    *fingerprints = Arc::new(if force { Default::default() } else { sched.catalog.fingerprint_map() });
    coord.cache_state_base = if sched.catalog.count() > 0 { "verifying".into() } else { "empty".into() };

    sched.control.active_runs.lock_recover().clear();
}

fn flush_and_prune_completed(
    sched: &SessionTaskScheduler,
    coord: &mut RunCoordinator,
) {
    if sched.control.clearing_cache.load(Ordering::Relaxed) {
        return;
    }
    let mut newly_pruned_ids = Vec::new();
    for (id, run) in &coord.runs {
        let clean = run.finished.load(Ordering::Relaxed)
            && run.thread_done.load(Ordering::Relaxed)
            && !run.incomplete.load(Ordering::Relaxed)
            && !run.panicked.load(Ordering::Relaxed)
            && !run.is_aborted()
            && !coord.failed_prune_tokens.contains(&run.generation)
            && !coord.finished_pruned_tokens.contains(&run.generation);
        if clean {
            newly_pruned_ids.push((id.clone(), run.generation));
        }
    }
    for (id, token) in newly_pruned_ids {
        match sched.catalog.prune_completed_provider(&id, token) {
            Ok(_) => {
                coord.finished_pruned_tokens.insert(token);
                coord.clean_finished.insert(id);
            }
            Err(e) => {
                // Never mark pruned on failure: retry on a later tick, keep previous cached rows safe.
                coord.failed_prune_tokens.insert(token);
                let msg = format!("Cache reconciliation deferred for {id}: {e}");
                if !coord.warnings.iter().any(|w| w.starts_with(&format!("Cache reconciliation deferred for {id}:"))) {
                    coord.warnings.push(msg);
                }
            }
        }
    }
    if !coord.clean_finished.is_empty() {
        let mut complete: Vec<String> = sched.catalog.complete_providers().into_iter().collect();
        for id in &coord.clean_finished {
            if !complete.contains(id) { complete.push(id.clone()); }
        }
        let _ = sched.catalog.finish_generation(&complete);
    }
}

fn run_coordinator_step(
    sched: &Arc<SessionTaskScheduler>,
    coord: &mut RunCoordinator,
    fingerprints: Arc<FingerprintMap>,
    event_tx: &mpsc::SyncSender<WorkerEvent>,
    event_rx: &mpsc::Receiver<WorkerEvent>,
    carry_batches: &mut BTreeMap<u64, Vec<CatalogRecord>>,
) {
    let paused = sched.control.paused.load(Ordering::Relaxed);
    let cancel_now = sched.control.cancel_requested.load(Ordering::Relaxed);

    if paused {
        if coord.paused_since.is_none() {
            coord.paused_since = Some(Instant::now());
            coord.rate_per_sec = None;
            coord.progress_samples.clear();
        }
        for run in coord.runs.values() {
            if !run.finished.load(Ordering::Relaxed) {
                *run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
            }
        }
    } else if coord.paused_since.is_some() {
        coord.paused_since = None;
        coord.progress_samples.clear();
        coord.rate_per_sec = None;
        for run in coord.runs.values() {
            *run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        }
    }

    let governor_decision: GovernorDecision = sched.governor.evaluate();
    let throttled_now = governor_decision.reconnecting
        || (governor_decision.pause_fts && governor_decision.level >= PressureLevel::Heavy);
    if throttled_now && !paused {
        for run in coord.runs.values() {
            if !run.finished.load(Ordering::Relaxed) {
                *run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
            }
        }
    }

    if !paused {
        for run in coord.runs.values() {
            if run.finished.load(Ordering::Relaxed) || run.is_aborted() { continue; }
            let stall = run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()).elapsed();
            if stall >= sched.timings.quarantine_after {
                run.quarantined.store(true, Ordering::Relaxed);
                run.cancelled.store(true, Ordering::Relaxed);
                run.incomplete.store(true, Ordering::Relaxed);
                coord.warnings.push(format!(
                    "Provider {} did not respond to storage for over {}s and was isolated; other providers continue.",
                    run.provider_id,
                    sched.timings.quarantine_after.as_secs().max(1)
                ));
            }
        }
    }

    if !cancel_now && !paused {
        let mut deferred_in_pass = 0usize;
        loop {
            if deferred_in_pass >= coord.pending_queue.len().max(1) {
                break;
            }
            let active_slots = coord.runs.values().filter(|r| {
                !r.finished.load(Ordering::Relaxed) && !r.is_aborted()
            }).count();
            let pool_busy = sched.pool.in_flight.load(Ordering::Relaxed);
            if active_slots >= MAX_CONCURRENT_PROVIDERS || pool_busy >= MAX_BG_IN_FLIGHT_JOBS {
                break;
            }
            if governor_decision.reconnecting {
                break;
            }
            let Some(next_id) = coord.pending_queue.pop_front() else { break; };
            if coord.runs.get(&next_id).is_some_and(|r| !r.thread_done.load(Ordering::Relaxed)) {
                // Previous run of the same provider (cancelled/quarantined/superseded retry) is still
                // unwinding: never overlap two scanners sharing FileParseCache on one provider.
                coord.pending_queue.push_back(next_id);
                deferred_in_pass += 1;
                continue;
            }
            deferred_in_pass = 0;
            if sched.control.skip_directives.lock_recover().contains(&next_id) {
                let run = ProviderRun::new(next_id.clone(), sched.next_token());
                run.skipped.store(true, Ordering::Relaxed);
                run.finished.store(true, Ordering::Relaxed);
                run.thread_done.store(true, Ordering::Relaxed);
                coord.runs.insert(next_id.clone(), run);
                continue;
            }
            dispatch_provider(sched, coord, &next_id, &fingerprints, event_tx);
        }
    }

    let all_dispatched_done = coord.pending_queue.is_empty() && coord.runs.values().all(|r| {
        r.finished.load(Ordering::Relaxed) || r.quarantined.load(Ordering::Relaxed)
            || r.skipped.load(Ordering::Relaxed)
    });

    // Prune cleanly finished providers only AFTER their streamed/final batches have committed.
    if coord.last_catalog_commit.elapsed() >= Duration::from_millis(500) || all_dispatched_done {
        drain_worker_events(sched, coord, event_rx, carry_batches);
        flush_all_carried(sched, coord, carry_batches);
        flush_and_prune_completed(sched, coord);
    }

    if cancel_now {
        // Drain and commit every item workers already produced before publishing terminal state.
        // Workers send on the channel before setting finished/abort flags, so once flags are observed
        // draining the channel collects all pre-abort items; stragglers after abort are not accepted.
        drain_worker_events(sched, coord, event_rx, carry_batches);
        flush_all_carried(sched, coord, carry_batches);
        flush_and_prune_completed(sched, coord);
        finish_run_now(sched, coord, SessionScanState::Cancelled, None);
        return;
    }

    if all_dispatched_done {
        drain_worker_events(sched, coord, event_rx, carry_batches);
        flush_all_carried(sched, coord, carry_batches);
        flush_and_prune_completed(sched, coord);
        let has_warning = coord.runs.values().any(|r| {
            r.quarantined.load(Ordering::Relaxed) || r.panicked.load(Ordering::Relaxed)
                || r.incomplete.load(Ordering::Relaxed) || r.skipped.load(Ordering::Relaxed)
        }) || !coord.warnings.is_empty() || coord.commit_error.is_some();
        let state = if has_warning { SessionScanState::Partial } else { SessionScanState::Completed };
        let error = if !coord.warnings.is_empty() {
            Some(coord.warnings.join(" "))
        } else if let Some(e) = coord.commit_error.clone() {
            Some(format!("Metadata cache write warning: {e}"))
        } else if has_warning {
            Some("Some session sources could not be fully read or were skipped. Previously cached results were preserved.".into())
        } else {
            None
        };
        finish_run_now(sched, coord, state, error);
        return;
    }

    update_rate_estimate(coord, paused || throttled_now, paused || throttled_now);

    if coord.last_snapshot_publish.elapsed() >= SNAPSHOT_INTERVAL {
        let state_override = if paused { Some(SessionScanState::Paused) }
            else if throttled_now { Some(SessionScanState::Throttled) }
            else { None };
        let reason = if paused { Some("Paused by user".into()) }
            else if throttled_now { Some(governor_decision.reason.clone().unwrap_or_else(|| "Foreground traffic priority".into())) }
            else { None };
        let snap = build_snapshot(sched, coord, true, state_override, reason);
        publish_snapshot(&sched.control, snap);
        coord.last_snapshot_publish = Instant::now();
    }
}

fn update_rate_estimate(coord: &mut RunCoordinator, suppress: bool, reset_window: bool) {
    let now = Instant::now();
    let processed: usize = coord.runs.values().map(|r| r.processed_files.load(Ordering::Relaxed)).sum();
    if reset_window {
        coord.progress_samples.clear();
        coord.rate_per_sec = None;
        return;
    }
    coord.progress_samples.push_back((now, processed));
    while coord.progress_samples.front().map(|(t, _)| now.duration_since(*t) > Duration::from_secs(15)).unwrap_or(false) {
        coord.progress_samples.pop_front();
    }
    if let (Some((first_t, first_n)), Some((last_t, last_n))) = (coord.progress_samples.front(), coord.progress_samples.back()) {
        let dt = last_t.duration_since(*first_t).as_secs_f64();
        if dt >= 2.0 && *last_n >= *first_n {
            let rate = (*last_n - *first_n) as f64 / dt;
            coord.rate_per_sec = if rate > 0.1 { Some(rate) } else { None };
        } else {
            coord.rate_per_sec = None;
        }
    } else {
        coord.rate_per_sec = None;
    }
    if suppress { coord.rate_per_sec = None; }
}

fn finish_run_now(
    sched: &SessionTaskScheduler,
    coord: &mut RunCoordinator,
    state: SessionScanState,
    error: Option<String>,
) {
    let mut snap = build_snapshot(sched, coord, false, Some(state), None);
    snap.completed_at = Some(now_ms());
    let healthy = state == SessionScanState::Completed && error.is_none() && coord.commit_error.is_none();
    snap.error = error.or_else(|| coord.commit_error.clone());
    if state == SessionScanState::Completed || state == SessionScanState::Partial {
        snap.phase = SessionScanPhase::Completed;
        snap.cache_state = if !sched.catalog.is_persistent() { "memory_only".into() }
            else if healthy { "verified".into() } else { "cached_unverified".into() };
        snap.cache_updated_at = sched.catalog.last_updated_at();
        // Total sessions known once all non-skipped/quarantined runs completed; only claim exact total if clean.
        if state == SessionScanState::Completed {
            snap.total = Some(snap.processed);
        }
    } else if state == SessionScanState::Cancelled {
        snap.phase = SessionScanPhase::Completed;
        snap.cache_state = if sched.catalog.count() > 0 { "cached_unverified".into() } else { "empty".into() };
        snap.cache_state = if sched.catalog.is_persistent() { snap.cache_state } else { "memory_only".into() };
        snap.cache_updated_at = sched.catalog.last_updated_at();
    }
    let fts = search::detailed_status();
    snap.indexed_messages = fts.indexed_messages.unwrap_or(0);
    snap.index_bytes = fts.index_bytes.unwrap_or(0);
    snap.indexed = sched.catalog.count();
    snap.rate_per_sec = None;
    snap.estimated_remaining_secs = None;
    snap.no_progress_ms = 0;
    publish_snapshot(&sched.control, snap);

    {
        let mut active = sched.control.active_runs.lock_recover();
        for (id, run) in &coord.runs {
            if active.get(id).map(|r| r.generation == run.generation).unwrap_or(false) {
                active.remove(id);
            }
        }
    }
    coord.running = false;
    coord.accept_events = false;
    coord.pending_queue.clear();
    sched.control.paused.store(false, Ordering::Relaxed);
    sched.control.cancel_requested.store(false, Ordering::Relaxed);
}

fn dispatch_provider(
    sched: &Arc<SessionTaskScheduler>,
    coord: &mut RunCoordinator,
    provider_id: &str,
    fingerprints: &Arc<FingerprintMap>,
    event_tx: &mpsc::SyncSender<WorkerEvent>,
) {
    let Some((_, scanner_fn)) = sched.scanners.iter().find(|(k, _)| k == provider_id) else { return; };
    let token = sched.next_token();
    let run = ProviderRun::new(provider_id.to_string(), token);
    if !sched.is_provider_enabled(provider_id) {
        run.skipped.store(true, Ordering::Relaxed);
        run.finished.store(true, Ordering::Relaxed);
        run.thread_done.store(true, Ordering::Relaxed);
        coord.runs.insert(provider_id.to_string(), run);
        return;
    }
    let run_for_job = run.clone();
    let scanner = scanner_fn.clone();
    let governor = sched.governor.clone();
    let paused = sched.control.paused.clone();
    let fp = fingerprints.clone();
    let tx = event_tx.clone();
    let sched_weak = Arc::downgrade(sched);
    sched.provider_jobs_running.fetch_add(1, Ordering::Relaxed);
    let enqueued = sched.pool.enqueue(move || {
        let _guard = filebox_hooks::install(HookContext {
            run: run_for_job.clone(),
            governor,
            paused,
            fingerprints: fp,
            tx,
            buffer: Vec::new(),
            emitted_sigs: std::collections::HashMap::new(),
            window_start: Instant::now(),
            busy_ms: 0.0,
        });
        let result = catch_unwind(AssertUnwindSafe(|| {
            let mut status = ScanStatus::default();
            let metas = scanner(&mut status);
            run_for_job.incomplete.store(status.incomplete, Ordering::Relaxed);
            filebox_hooks::complete_run_metas(&metas);
        }));
        if result.is_err() {
            run_for_job.panicked.store(true, Ordering::Relaxed);
            run_for_job.incomplete.store(true, Ordering::Relaxed);
            if let Ok(mut err) = run_for_job.error.lock() {
                *err = Some("Provider scanner failed unexpectedly; other providers unaffected.".into());
            }
        }
        run_for_job.finished.store(true, Ordering::Relaxed);
        run_for_job.last_progress_ms.store(now_ms(), Ordering::Relaxed);
        *run_for_job.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        run_for_job.thread_done.store(true, Ordering::Relaxed);
        if let Some(sched) = sched_weak.upgrade() {
            sched.provider_jobs_running.fetch_sub(1, Ordering::Relaxed);
        }
    });
    if !enqueued {
        sched.provider_jobs_running.fetch_sub(1, Ordering::Relaxed);
        run.error.lock().unwrap_or_else(|e| e.into_inner()).replace("Background worker pool unavailable.".into());
        run.panicked.store(true, Ordering::Relaxed);
        run.finished.store(true, Ordering::Relaxed);
        run.thread_done.store(true, Ordering::Relaxed);
    }
    sched.control.active_runs.lock_recover().insert(provider_id.to_string(), run.clone());
    coord.runs.insert(provider_id.to_string(), run);
}

impl SessionTaskScheduler {
    fn next_token(&self) -> u64 {
        self.generation_counter.fetch_add(1, Ordering::Relaxed).saturating_add(1)
    }
}

fn build_snapshot(
    sched: &SessionTaskScheduler,
    coord: &RunCoordinator,
    include_active_no_progress: bool,
    state_override: Option<SessionScanState>,
    throttle_override: Option<String>,
) -> SessionScanSnapshot {
    let mut providers = Vec::with_capacity(coord.target_providers.len());
    let mut discovered = 0usize;
    let mut processed = 0usize;
    let mut unchanged = 0usize;
    let mut failed = 0usize;
    let mut skipped_files = 0usize;
    let mut all_totals_known = coord.running && !coord.target_providers.is_empty();
    let mut any_waiting_storage = false;
    let mut max_no_progress_ms = 0u64;
    let mut last_progress_at: Option<i64> = coord.started_at;
    let mut current_provider: Option<String> = None;
    let paused = sched.control.paused.load(Ordering::Relaxed);
    let cancel = sched.control.cancel_requested.load(Ordering::Relaxed);
    let governor = sched.governor.evaluate();
    let governor_throttled = governor.reconnecting || (governor.pause_fts && governor.level >= PressureLevel::Heavy);
    let governor_light_throttle = governor_throttled || governor.scan_delay >= Duration::from_millis(40);

    for id in &coord.target_providers {
        let Some(run) = coord.runs.get(id) else {
            all_totals_known = false;
            providers.push(ProviderScanProgress {
                provider_id: id.clone(),
                status: if paused { SessionProviderStatus::Paused } else { SessionProviderStatus::Waiting },
                discovered: 0,
                processed: 0,
                total: None,
                last_progress_at: None,
                error: None,
            });
            continue;
        };
        let is_finished = run.finished.load(Ordering::Relaxed);
        let is_quarantined = run.quarantined.load(Ordering::Relaxed);
        let is_skipped = run.skipped.load(Ordering::Relaxed);
        let is_cancelled = run.cancelled.load(Ordering::Relaxed);
        let proc_n = run.processed_files.load(Ordering::Relaxed);
        let has_total = run.has_exact_total.load(Ordering::Relaxed) || (is_finished && !is_quarantined);
        let file_total = run.total_files.load(Ordering::Relaxed).max(proc_n);
        let disc_n = run.discovered.load(Ordering::Relaxed).max(proc_n).max(if has_total { file_total } else { 0 });

        let stall_ms = if include_active_no_progress && !is_finished && !is_quarantined && !is_skipped && !paused && !governor_throttled {
            run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()).elapsed().as_millis() as u64
        } else { 0 };
        if !is_finished && !is_quarantined && !is_skipped {
            max_no_progress_ms = max_no_progress_ms.max(stall_ms);
            if stall_ms >= sched.timings.waiting_storage_after.as_millis() as u64 && !governor_throttled {
                any_waiting_storage = true;
            }
        }

        let status = if is_quarantined {
            SessionProviderStatus::Quarantined
        } else if is_skipped {
            SessionProviderStatus::Skipped
        } else if run.panicked.load(Ordering::Relaxed) {
            SessionProviderStatus::Failed
        } else if is_cancelled {
            SessionProviderStatus::Cancelled
        } else if is_finished {
            SessionProviderStatus::Completed
        } else if paused {
            SessionProviderStatus::Paused
        } else if stall_ms >= sched.timings.waiting_storage_after.as_millis() as u64 {
            SessionProviderStatus::WaitingStorage
        } else if governor_light_throttle {
            SessionProviderStatus::Throttled
        } else if !run.streamed.load(Ordering::Relaxed) && proc_n == 0 {
            SessionProviderStatus::Discovering
        } else {
            SessionProviderStatus::Scanning
        };

        if matches!(status, SessionProviderStatus::Scanning | SessionProviderStatus::Discovering
            | SessionProviderStatus::WaitingStorage | SessionProviderStatus::Throttled) && current_provider.is_none() {
            current_provider = Some(id.clone());
        }

        let lp = run.last_progress_ms.load(Ordering::Relaxed);
        if lp > 0 {
            last_progress_at = Some(last_progress_at.map_or(lp, |prev: i64| prev.max(lp)));
        }
        discovered = discovered.saturating_add(disc_n);
        processed = processed.saturating_add(proc_n);
        unchanged = unchanged.saturating_add(run.unchanged_files.load(Ordering::Relaxed));
        failed = failed.saturating_add(run.failed_files.load(Ordering::Relaxed));
        if (is_skipped || is_cancelled || is_quarantined) && has_total && file_total > proc_n {
            skipped_files = skipped_files.saturating_add(file_total - proc_n);
        }
        if !has_total && !is_quarantined && !is_skipped {
            all_totals_known = false;
        }
        let total = if has_total && !is_quarantined { Some(file_total) } else { None };
        let error = run.error.lock().unwrap_or_else(|e| e.into_inner()).clone();
        providers.push(ProviderScanProgress {
            provider_id: id.clone(),
            status,
            discovered: disc_n,
            processed: proc_n,
            total,
            last_progress_at: if lp > 0 { Some(lp) } else { None },
            error,
        });
    }

    // Lingering threads = runs that already left scheduling (aborted/quarantined) yet native thread has not exited.
    let lingering_workers = coord.runs.values()
        .filter(|r| !r.thread_done.load(Ordering::Relaxed) && r.is_aborted())
        .count();

    let countable = providers.iter().any(|p| !matches!(p.status, SessionProviderStatus::Quarantined | SessionProviderStatus::Skipped));
    let total: Option<usize> = if all_totals_known && countable {
        Some(providers.iter().map(|p| p.total.unwrap_or(0)).sum::<usize>().max(processed))
    } else {
        None
    };

    let base_state = if cancel {
        SessionScanState::Cancelling
    } else if paused && coord.running {
        SessionScanState::Paused
    } else if any_waiting_storage && coord.running {
        SessionScanState::WaitingStorage
    } else if governor_throttled && coord.running {
        SessionScanState::Throttled
    } else if !coord.running {
        if coord.completed_at.is_some() { SessionScanState::Completed } else { SessionScanState::Idle }
    } else if coord.runs.is_empty() && !coord.pending_queue.is_empty() {
        SessionScanState::Preparing
    } else {
        SessionScanState::Scanning
    };

    let phase = if !coord.running {
        if coord.completed_at.is_some() { SessionScanPhase::Completed } else { SessionScanPhase::Idle }
    } else if base_state == SessionScanState::Preparing {
        SessionScanPhase::Preparing
    } else if providers.iter().any(|p| p.status == SessionProviderStatus::Discovering || p.status == SessionProviderStatus::Waiting) {
        SessionScanPhase::Discovering
    } else {
        SessionScanPhase::Metadata
    };

    let storage_kind = sched.catalog.storage_status().0;
    let cache_state = if storage_kind == "memory" || !sched.catalog.is_persistent() {
        "memory_only".into()
    } else if coord.cache_state_base == "empty" && sched.catalog.count() == 0 {
        "empty".into()
    } else if coord.running {
        coord.cache_state_base.clone()
    } else if matches!(state_override, Some(SessionScanState::Cancelled)) {
        "cached_unverified".into()
    } else if coord.completed_at.is_some() {
        "verified".into()
    } else {
        coord.cache_state_base.clone()
    };

    let eta = match (total, coord.rate_per_sec) {
        (Some(t), Some(rate)) if rate > 0.1 && coord.running && !paused && !governor_throttled && !any_waiting_storage => {
            if t > processed { Some((t - processed) as f64 / rate) } else { None }
        }
        _ => None,
    };

    SessionScanSnapshot {
        task_id: coord.task_id.clone(),
        generation: coord.generation,
        revision: 0,
        phase,
        state: state_override.unwrap_or(base_state),
        discovered: discovered.max(processed),
        total,
        processed,
        indexed: sched.catalog.count(),
        unchanged,
        skipped: skipped_files,
        failed,
        indexed_messages: 0,
        current_provider,
        providers,
        started_at: coord.started_at,
        last_progress_at,
        completed_at: coord.completed_at,
        estimated_remaining_secs: eta,
        rate_per_sec: if coord.running { coord.rate_per_sec } else { None },
        throttle_reason: throttle_override.or_else(|| {
            if state_override == Some(SessionScanState::Throttled) { governor.reason }
            else if any_waiting_storage { Some("Storage is responding slowly; isolating unresponsive sources.".into()) }
            else { None }
        }),
        index_bytes: 0,
        error: None,
        cache_state,
        cache_updated_at: sched.catalog.last_updated_at(),
        parse_version: PARSE_VERSION,
        no_progress_ms: if paused || governor_throttled || !coord.running { 0 } else { max_no_progress_ms },
        lingering_workers,
    }
}
// </FILEBOX_SPECIFIC_CODE>
