// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox stress, recovery and degradation tests.
// Filebox custom test module; local replacements enclosed in paired Filebox markers.
// <FILEBOX_SPECIFIC_CODE>
//! Compressed stress and fault-recovery coverage supplementing scheduler_catalog.rs:
//! - 6,000-session catalog pagination latency (<500 ms cached reads) under concurrent browser readers
//! - repeated interrupted scans and restarts never losing committed rows or re-parsing unchanged files
//! - foreground reconnect/load pressure pausing background progress and recovering afterwards
//! - corrupt full-text index never breaking metadata browsing or touching raw transcripts

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use filebox_protocol::session_manager::{SessionManagerSettingsUpdate, SessionScanState};
use session_manager::filebox_hooks;
use session_manager::governor::{ForegroundSample, ResourceGovernor};
use session_manager::scheduler::{ProviderScannerFn, ScanTimings, SessionTaskScheduler};
use session_manager::session_manager::providers::utils::ScanStatus;
use session_manager::session_manager::SessionMeta as InternalMeta;
use session_manager::storage::{set_global_storage, SessionManagerStorage};

fn serial_guard() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn imeta(provider: &str, id: &str, path: &str, ts: i64) -> InternalMeta {
    InternalMeta {
        provider_id: provider.into(),
        session_id: id.into(),
        title: Some(format!("Title {id}")),
        summary: None,
        project_dir: Some("/proj".into()),
        created_at: Some(ts),
        last_active_at: Some(ts),
        source_path: Some(path.into()),
        resume_command: None,
    }
}

fn wait_until(timeout: Duration, mut cond: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if cond() { return true; }
        std::thread::sleep(Duration::from_millis(25));
    }
    cond()
}

fn hooked_scan(files: Vec<PathBuf>, delay: Duration, parsed: &AtomicUsize, status: &mut ScanStatus) -> Vec<InternalMeta> {
    let mut paths = files;
    filebox_hooks::prioritize_files(&mut paths);
    let mut out = Vec::new();
    for path in paths {
        if !filebox_hooks::before_file(&path) {
            status.incomplete = true;
            break;
        }
        let t0 = Instant::now();
        if delay > Duration::ZERO {
            std::thread::sleep(delay);
        }
        let len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(32);
        let mtime = filebox_hooks::mtime_ns(std::fs::metadata(&path).and_then(|m| m.modified()).ok());
        let cached = filebox_hooks::fingerprint_for(&path, len, mtime);
        let unchanged = cached.is_some();
        let meta = cached.or_else(|| {
            parsed.fetch_add(1, Ordering::Relaxed);
            let stem = path.file_stem()?.to_string_lossy().to_string();
            let provider = filebox_hooks::current_run().map(|r| r.provider_id.clone()).unwrap_or_else(|| "p".into());
            Some(imeta(&provider, &stem, &path.to_string_lossy(), 1_700_000_000_000))
        });
        filebox_hooks::after_file(meta.as_ref(), unchanged, len, mtime, false, t0.elapsed().as_secs_f64() * 1000.0);
        if let Some(m) = meta { out.push(m); }
    }
    filebox_hooks::flush_buffer();
    out
}

fn write_fake_files(root: &PathBuf, prefix: &str, count: usize) -> Vec<PathBuf> {
    let dir = root.join(prefix);
    std::fs::create_dir_all(&dir).unwrap();
    (0..count)
        .map(|i| {
            let p = dir.join(format!("{prefix}-{i:05}.jsonl"));
            std::fs::write(&p, b"{\"type\":\"meta\"}\n").unwrap();
            p
        })
        .collect()
}

#[test]
fn large_catalog_pages_stay_fast_with_many_concurrent_browser_readers() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let a_files = write_fake_files(&tmp.path().to_path_buf(), "alpha", 3_000);
    let b_files = write_fake_files(&tmp.path().to_path_buf(), "beta", 3_000);
    let a_parsed = Arc::new(AtomicUsize::new(0));
    let b_parsed = Arc::new(AtomicUsize::new(0));
    let active_runs = Arc::new(AtomicUsize::new(0));
    let max_concurrent = Arc::new(AtomicUsize::new(0));

    let mk = |files: Vec<PathBuf>, parsed: Arc<AtomicUsize>| -> ProviderScannerFn {
        let active = active_runs.clone();
        let peak = max_concurrent.clone();
        Arc::new(move |st: &mut ScanStatus| {
            let now = active.fetch_add(1, Ordering::Relaxed) + 1;
            peak.fetch_max(now, Ordering::Relaxed);
            let res = hooked_scan(files.clone(), Duration::ZERO, &parsed, st);
            active.fetch_sub(1, Ordering::Relaxed);
            res
        })
    };
    let scanners = vec![("alpha".into(), mk(a_files, a_parsed.clone())), ("beta".into(), mk(b_files, b_parsed.clone()))];
    let timings = ScanTimings { slow_after: Duration::from_secs(10), waiting_storage_after: Duration::from_secs(30), quarantine_after: Duration::from_secs(60), tick: Duration::from_millis(15) };
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), timings, None);

    // Five concurrent callers all ask to start a scan: only one shared task runs.
    let handles: Vec<_> = (0..5).map(|_| {
        let s = sched.clone();
        std::thread::spawn(move || s.start_scan(None, false).state)
    }).collect();
    for h in handles {
        let st = h.join().unwrap();
        assert!(matches!(st, SessionScanState::Preparing | SessionScanState::Discovering | SessionScanState::Scanning));
    }

    // Six simulated browsers polling status and paging while scan runs.
    let stop = Arc::new(AtomicBool::new(false));
    let max_page_ms = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let readers: Vec<_> = (0..6).map(|_| {
        let s = sched.clone();
        let stop = stop.clone();
        let max_ms = max_page_ms.clone();
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                let t0 = Instant::now();
                let snap = s.status_snapshot();
                let page = s.list_page(None, Some(50), None);
                assert!(page.sessions.len() <= 50);
                let ms = t0.elapsed().as_millis() as u64;
                max_ms.fetch_max(ms, Ordering::Relaxed);
                if snap.state == SessionScanState::Completed { break; }
                std::thread::sleep(Duration::from_millis(40));
            }
        })
    }).collect();

    assert!(wait_until(Duration::from_secs(30), || sched.status_snapshot().state == SessionScanState::Completed));
    stop.store(true, Ordering::Relaxed);
    for r in readers { r.join().unwrap(); }

    assert_eq!(max_concurrent.load(Ordering::Relaxed), 2, "at most 2 providers scan concurrently");
    let total = sched.list_page(None, Some(1), None).total;
    assert_eq!(total, 6_000);
    for offset in [0, 50, 1_000, 5_950] {
        let t0 = Instant::now();
        let page = sched.list_page(Some(offset), Some(100), None);
        assert!(t0.elapsed() < Duration::from_millis(500), "cached page read must stay well under 500 ms");
        assert!(page.sessions.len() <= 100);
    }
    assert!(max_page_ms.load(Ordering::Relaxed) < 500);

    // A second clean scan reuses fingerprints and skips parsing all 6,000 files.
    a_parsed.store(0, Ordering::Relaxed);
    b_parsed.store(0, Ordering::Relaxed);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(30), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(a_parsed.load(Ordering::Relaxed) + b_parsed.load(Ordering::Relaxed), 0, "unchanged files skipped via fingerprints");
}

#[test]
fn repeated_interruptions_and_restarts_preserve_committed_rows() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let data_dir = tmp.path().to_path_buf();
    let files = write_fake_files(&data_dir, "gamma", 600);
    let timings = || ScanTimings {
        slow_after: Duration::from_millis(120),
        waiting_storage_after: Duration::from_millis(400),
        quarantine_after: Duration::from_millis(1_000),
        tick: Duration::from_millis(10),
    };

    for round in 0..4u64 {
        let files_c = files.clone();
        let parsed = Arc::new(AtomicUsize::new(0));
        let scanners: Vec<(String, ProviderScannerFn)> = vec![("gamma".into(), Arc::new(move |st| hooked_scan(files_c.clone(), Duration::from_millis(2), &parsed, st)))];
        let gov = Arc::new(ResourceGovernor::new());
        let sched = SessionTaskScheduler::with_options(data_dir.clone(), Some(scanners), timings(), Some(gov.clone()));

        // Simulate reconnect / foreground pressure windows on odd rounds.
        if round % 2 == 1 {
            let pressure = Arc::new(AtomicBool::new(true));
            let pressure_c = pressure.clone();
            gov.set_probe(Arc::new(move || ForegroundSample {
                uplink_rate_bps: if pressure_c.load(Ordering::Relaxed) { 50 * 1024 * 1024 } else { 0 },
                fs_workers_busy: false,
                search_inflight: false,
                reconnecting: pressure_c.load(Ordering::Relaxed),
            }));
            sched.start_scan(None, false);
            std::thread::sleep(Duration::from_millis(120));
            pressure.store(false, Ordering::Relaxed);
        } else {
            sched.start_scan(None, false);
            std::thread::sleep(Duration::from_millis(160));
        }

        sched.cancel();
        assert!(wait_until(Duration::from_secs(2), || sched.status_snapshot().state == SessionScanState::Cancelled), "cancel scheduling must finish within 2s");
        let committed = sched.list_page(None, Some(50), None).total;
        assert!(committed > 0, "interrupted run must still keep rows committed in earlier batches");
        assert!(committed <= 600);
        drop(sched);
        std::thread::sleep(Duration::from_millis(80));

        // "Restart" Agent: fresh scheduler over same storage; cached committed rows available without scanning.
        let files_c2 = files.clone();
        let parsed2 = Arc::new(AtomicUsize::new(0));
        let p2 = parsed2.clone();
        let scanners2: Vec<(String, ProviderScannerFn)> = vec![("gamma".into(), Arc::new(move |st| hooked_scan(files_c2.clone(), Duration::ZERO, &p2, st)))];
        let sched2 = SessionTaskScheduler::with_options(data_dir.clone(), Some(scanners2), timings(), None);
        let _ = sched2.list_page(None, Some(50), None);
        assert!(wait_until(Duration::from_secs(3), || sched2.list_page(None, Some(50), None).total == committed), "committed cache recovered cross-restart before any new scan");

        // Full clean run converges to all 600 sessions without pruning valid rows on partial work.
        sched2.start_scan(None, false);
        assert!(wait_until(Duration::from_secs(10), || sched2.status_snapshot().state == SessionScanState::Completed));
        assert_eq!(sched2.list_page(None, Some(50), None).total, 600);
        drop(sched2);
        std::thread::sleep(Duration::from_millis(80));
    }
}

#[test]
fn corrupt_fts_database_never_blocks_metadata_browsing_or_touches_sources() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path();
    set_global_storage(SessionManagerStorage::new(data_dir));
    let storage = SessionManagerStorage::new(data_dir);
    session_manager::fs_probe::create_private_dir(&storage.cache_dir()).unwrap();

    let src_dir = data_dir.join("sessions/example/thread0");
    std::fs::create_dir_all(&src_dir).unwrap();
    let src_file = src_dir.join("session.v1.jsonl");
    let line1 = serde_json::json!({"type":"user/message", "data":{"content":[{"type":"text","text":"corruptftsprobe alpha"}]}});
    std::fs::write(&src_file, format!("{line1}\n")).unwrap();

    let index_path = storage.index_path();
    std::fs::write(&index_path, b"garbage bytes that are definitely not a sqlite database header........").unwrap();

    let mut settings = session_manager::storage::PersistedSessionSettings::default();
    settings.provider_config_dirs.insert("dsh".into(), data_dir.to_string_lossy().into_owned());
    settings.session_content_search_enabled = true;
    storage.save_settings(&settings).unwrap();

    let metas: Vec<InternalMeta> = (0..20).map(|i| imeta("dsh", &format!("m-{i}"), &src_file.to_string_lossy(), 1_700_000_000_000 + i as i64)).collect();
    // FTS source validation requires source_path to be a real source; catalog browsing itself uses metas.
    let scans: Vec<(String, ProviderScannerFn)> = vec![("dsh".into(), Arc::new(move |_st| metas.clone()))];
    let sched = SessionTaskScheduler::with_options(data_dir.to_path_buf(), Some(scans), ScanTimings {
        slow_after: Duration::from_secs(10), waiting_storage_after: Duration::from_secs(30), quarantine_after: Duration::from_secs(60), tick: Duration::from_millis(15),
    }, None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(5), || sched.status_snapshot().state == SessionScanState::Completed));

    // Status and page queries remain pure in-memory even if FTS DB is corrupt.
    let t0 = Instant::now();
    for _ in 0..20 {
        let _ = sched.status_snapshot();
        let page = sched.list_page(None, Some(50), None);
        assert_eq!(page.sessions.len(), 20);
    }
    assert!(t0.elapsed() < Duration::from_millis(100));

    // Enable FTS through service and trigger sync; whether upstream discards immediately or on next pass,
    // metadata browsing must continue to work and raw transcripts must remain intact.
    let svc = session_manager::SessionManagerService::with_data_dir(data_dir);
    svc.update_settings(SessionManagerSettingsUpdate { session_content_search_enabled: Some(true) }).unwrap();
    for _ in 0..3 {
        let _ = svc.sync_session_index(Some(true), |_| {});
        assert_eq!(sched.list_page(None, Some(50), None).total, 20);
        std::thread::sleep(Duration::from_millis(200));
    }
    assert!(std::fs::read_to_string(&src_file).unwrap().contains("corruptftsprobe alpha"));

    svc.update_settings(SessionManagerSettingsUpdate { session_content_search_enabled: Some(false) }).unwrap();
    let _ = svc.clear_session_index();
    assert!(std::fs::read_to_string(&src_file).unwrap().contains("corruptftsprobe alpha"));
}
// </FILEBOX_SPECIFIC_CODE>
