// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox scheduler, catalog and fault-injection tests.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Automated regression and fault-injection coverage for SessionPlan phases 1-6:
//! - bounded threads and <=2 concurrent providers under load and stuck NFS-like storage
//! - provider watchdog waiting_storage -> quarantine isolation without blocking other providers
//! - cooperative cancel/pause/resume/skip/retry and in-memory status/page latency
//! - catalog persistence across restarts, fingerprint skip, safe pruning rules, corruption/read-only fallback
//! - FTS detailed progress, pause/resume/cancel and cache clearing never touching original AI session files

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use filebox_protocol::session_manager::{
    SessionIndexControl, SessionManagerSettingsUpdate, SessionProviderStatus, SessionScanState,
};
use session_manager::filebox_hooks;
use session_manager::scheduler::{background_scan_enabled, ProviderScannerFn, ScanTimings, SessionTaskScheduler};
use session_manager::session_manager::providers::utils::ScanStatus;
use session_manager::session_manager::SessionMeta as InternalMeta;
use session_manager::storage::{set_global_storage, SessionManagerStorage};
use session_manager::SessionManagerService;

fn serial_guard() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn fast_timings() -> ScanTimings {
    ScanTimings {
        slow_after: Duration::from_millis(80),
        waiting_storage_after: Duration::from_millis(250),
        quarantine_after: Duration::from_millis(600),
        tick: Duration::from_millis(15),
    }
}

fn imeta(provider: &str, id: &str, path: &str, ts: i64) -> InternalMeta {
    InternalMeta {
        provider_id: provider.into(),
        session_id: id.into(),
        title: Some(format!("Session {id}")),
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
        std::thread::sleep(Duration::from_millis(20));
    }
    cond()
}

/// Mirrors FileParseCache::scan_with_status hook sequence over synthetic files on disk.
fn run_hooked_files(
    files: Vec<PathBuf>,
    parse_fail: &dyn Fn(&Path) -> bool,
    parse_delay: Duration,
    status: &mut ScanStatus,
    parsed: &AtomicUsize,
) -> Vec<InternalMeta> {
    let mut paths = files;
    filebox_hooks::prioritize_files(&mut paths);
    let mut sessions = Vec::new();
    for path in paths {
        if !filebox_hooks::before_file(&path) {
            status.incomplete = true;
            break;
        }
        let started = Instant::now();
        let Some(mfs) = std::fs::metadata(&path).ok() else {
            filebox_hooks::after_file(None, false, 0, None, true, 0.5);
            continue;
        };
        let len = mfs.len();
        let mtime = filebox_hooks::mtime_ns(mfs.modified().ok());
        if parse_delay > Duration::ZERO {
            std::thread::sleep(parse_delay);
        }
        if parse_fail(&path) {
            status.incomplete = true;
            filebox_hooks::after_file(None, false, len, mtime, true, 0.5);
            continue;
        }
        let from_cache = filebox_hooks::fingerprint_for(&path, len, mtime);
        let unchanged = from_cache.is_some();
        let meta = match from_cache {
            Some(m) => Some(m),
            None => {
                parsed.fetch_add(1, Ordering::Relaxed);
                let id = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                let provider = filebox_hooks::current_run().map(|r| r.provider_id.clone()).unwrap_or_else(|| "test".into());
                Some(imeta(&provider, &id, &path.to_string_lossy(), 1_700_000_000_000))
            }
        };
        filebox_hooks::after_file(meta.as_ref(), unchanged, len, mtime, false, started.elapsed().as_secs_f64() * 1000.0);
        if let Some(m) = meta {
            sessions.push(m);
        }
    }
    filebox_hooks::flush_buffer();
    sessions
}

#[test]
fn lazy_startup_and_instant_in_memory_status_and_pages() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().join("agent-data");
    let calls = Arc::new(AtomicUsize::new(0));
    let calls2 = calls.clone();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![("claude".into(), Arc::new(move |_st| {
        calls2.fetch_add(1, Ordering::Relaxed);
        vec![imeta("claude", "s1", "/fake/1.jsonl", 100)]
    }))];

    let storage = SessionManagerStorage::new(&data_dir);
    let catalog_db = storage.catalog_path();
    let svc = SessionManagerService::with_data_dir(&data_dir);
    assert!(!catalog_db.exists(), "catalog DB must not be created on service init");

    let sched = SessionTaskScheduler::with_options(data_dir.clone(), Some(scanners), fast_timings(), None);
    assert_eq!(calls.load(Ordering::Relaxed), 0);
    assert!(!catalog_db.exists(), "catalog DB must not be created on scheduler construction");

    for _ in 0..50 {
        let t0 = Instant::now();
        let snap = sched.status_snapshot();
        assert_eq!(snap.state, SessionScanState::Idle);
        assert_eq!(snap.total, None);
        let page = sched.list_page(None, None, None);
        assert!(!page.has_more);
        assert!(t0.elapsed() < Duration::from_millis(30));
    }

    let snap = sched.start_scan(None, false);
    assert_eq!(snap.state, SessionScanState::Preparing);
    assert!(wait_until(Duration::from_secs(2), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    let page = sched.list_page(None, Some(50), None);
    assert_eq!(page.sessions.len(), 1);
    assert_eq!(page.total, 1);
    assert_eq!(page.cache_state, "verified");
    let _ = svc;
}

#[test]
fn stuck_storage_provider_enters_waiting_then_quarantined_while_others_finish() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let release_rx = Arc::new(Mutex::new(release_rx));

    let slow: ProviderScannerFn = Arc::new(move |_st| {
        let rx = release_rx.lock().unwrap_or_else(|e| e.into_inner());
        let _ = rx.recv_timeout(Duration::from_secs(10));
        Vec::new()
    });
    let fast_mem = |id: &'static str| -> ProviderScannerFn {
        Arc::new(move |_st| (0..40).map(|i| imeta(id, &format!("{id}-{i}"), &format!("/p/{id}/{i}.jsonl"), 1_700_000_000_000 + i as i64)).collect())
    };

    let scanners = vec![
        ("slow".to_string(), slow),
        ("fast-a".to_string(), fast_mem("fast-a")),
        ("fast-b".to_string(), fast_mem("fast-b")),
    ];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);

    assert!(wait_until(Duration::from_secs(2), || {
        let s = sched.status_snapshot();
        s.providers.iter().any(|p| p.provider_id == "slow" && p.status == SessionProviderStatus::WaitingStorage)
    }), "stuck provider should surface waiting_storage before quarantine");

    assert!(wait_until(Duration::from_secs(3), || {
        let s = sched.status_snapshot();
        s.state == SessionScanState::Partial
            && s.providers.iter().any(|p| p.provider_id == "slow" && p.status == SessionProviderStatus::Quarantined)
    }), "stuck provider must be quarantined and task finish as Partial");

    let snap = sched.status_snapshot();
    assert!(snap.lingering_workers >= 1, "hung thread should still be accounted as lingering");
    assert_eq!(snap.providers.iter().find(|p| p.provider_id == "fast-a").unwrap().status, SessionProviderStatus::Completed);
    assert_eq!(snap.providers.iter().find(|p| p.provider_id == "fast-b").unwrap().status, SessionProviderStatus::Completed);

    let t0 = Instant::now();
    let page = sched.list_page(None, Some(200), None);
    assert_eq!(page.sessions.len(), 80, "providers: {:?}", page.sessions.iter().map(|s| (&s.provider_id, &s.session_id)).collect::<std::collections::BTreeSet<_>>().iter().take(10).collect::<Vec<_>>());
    assert!(t0.elapsed() < Duration::from_millis(50));

    let _ = release_tx.send(());
}

#[test]
fn provider_concurrency_never_exceeds_two() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let active = Arc::new(AtomicUsize::new(0));
    let max_seen = Arc::new(AtomicUsize::new(0));
    let mut scanners = Vec::new();
    for p in 0..8 {
        let active = active.clone();
        let max_seen = max_seen.clone();
        let id = format!("prov-{p}");
        let id_c = id.clone();
        let f: ProviderScannerFn = Arc::new(move |_st| {
            let now = active.fetch_add(1, Ordering::SeqCst) + 1;
            max_seen.fetch_max(now, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(120));
            active.fetch_sub(1, Ordering::SeqCst);
            (0..5).map(|i| imeta(&id_c, &format!("s-{i}"), &format!("/{id_c}/{i}.jsonl"), i as i64)).collect()
        });
        scanners.push((id, f));
    }
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(5), || sched.status_snapshot().state == SessionScanState::Completed));
    let seen = max_seen.load(Ordering::SeqCst);
    assert!(seen <= 2, "concurrent providers exceeded cap 2: {seen}");
    assert!(seen >= 1);
    let pg = sched.list_page(None, Some(200), None);
    assert_eq!(pg.total, 40, "providers: {:?}, first: {:?}", pg.sessions.iter().map(|s| &s.provider_id).collect::<std::collections::BTreeSet<_>>(), pg.sessions.first());
}

#[test]
fn cancel_stops_new_dispatches_within_two_seconds_and_keeps_committed_rows() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let started = Arc::new(AtomicUsize::new(0));
    let mut scanners = Vec::new();
    for p in 0..6 {
        let started = started.clone();
        let pid = format!("prov-{p}");
        let pid_in = pid.clone();
        let f: ProviderScannerFn = Arc::new(move |_st| {
            started.fetch_add(1, Ordering::Relaxed);
            let mut paths: Vec<PathBuf> = (0..600).map(|i| PathBuf::from(format!("/{pid_in}/f{i:05}.jsonl"))).collect();
            filebox_hooks::prioritize_files(&mut paths);
            let mut out = Vec::new();
            for (i, p) in paths.into_iter().enumerate() {
                if !filebox_hooks::before_file(&p) { break; }
                if i >= 32 {
                    // Slow tail so cancellation lands after first 32 items flushed.
                    std::thread::sleep(Duration::from_millis(4));
                }
                let m = imeta(&pid_in, &format!("s{i}"), p.to_str().unwrap(), i as i64);
                filebox_hooks::after_file(Some(&m), false, 64, Some(i as i64), false, 0.05);
                out.push(m);
            }
            Vec::new()
        });
        scanners.push((pid, f));
    }
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(2), || sched.status_snapshot().processed >= 64));
    let t0 = Instant::now();
    let c = sched.cancel();
    assert!(t0.elapsed() < Duration::from_millis(50));
    assert!(matches!(c.state, SessionScanState::Cancelling | SessionScanState::Cancelled));
    assert!(wait_until(Duration::from_secs(2), || sched.status_snapshot().state == SessionScanState::Cancelled),
        "cancel must settle within 2s scheduling stop");
    std::thread::sleep(Duration::from_millis(100));
    let calls_after = started.load(Ordering::Relaxed);
    assert!(calls_after <= 2, "queued providers kept starting after cancel: {calls_after}, snap: {:?}", sched.status_snapshot());
    assert!(sched.list_page(None, Some(200), None).total >= 32,
        "already-committed metadata must survive cancellation");
}

#[test]
fn pause_resume_freezes_and_continues_progress() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let mk = |pid: &'static str| -> ProviderScannerFn {
        Arc::new(move |_st| {
            let mut paths: Vec<PathBuf> = (0..200).map(|i| PathBuf::from(format!("/{pid}/f{i:04}.jsonl"))).collect();
            filebox_hooks::prioritize_files(&mut paths);
            for p in paths {
                if !filebox_hooks::before_file(&p) { break; }
                let m = imeta(pid, p.file_stem().unwrap().to_str().unwrap(), p.to_str().unwrap(), 1234);
                filebox_hooks::after_file(Some(&m), false, 64, Some(100), false, 0.2);
                std::thread::sleep(Duration::from_millis(2));
            }
            Vec::new()
        })
    };
    let scanners = vec![("alpha".into(), mk("alpha")), ("beta".into(), mk("beta"))];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(2), || sched.status_snapshot().processed >= 20));
    sched.pause();
    std::thread::sleep(Duration::from_millis(250));
    assert_eq!(sched.status_snapshot().state, SessionScanState::Paused);
    let p1 = sched.status_snapshot().processed;
    std::thread::sleep(Duration::from_millis(250));
    let p2 = sched.status_snapshot().processed;
    assert_eq!(p1, p2, "processed count must freeze while paused ({p1} -> {p2})");
    sched.resume();
    assert!(wait_until(Duration::from_secs(5), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(sched.list_page(None, Some(200), None).total, 400);
}

#[test]
fn skip_and_retry_provider_manage_single_provider_lifecycle() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let fail_beta = Arc::new(AtomicBool::new(true));
    let fb = fail_beta.clone();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![
        ("alpha".into(), Arc::new(|_st| (0..10).map(|i| imeta("alpha", &format!("a{i}"), &format!("/a/{i}"), i as i64)).collect())),
        ("beta".into(), Arc::new(move |st| {
            if fb.load(Ordering::Relaxed) {
                st.incomplete = true;
                return vec![imeta("beta", "partial-only", "/b/partial", 99)];
            }
            (0..12).map(|i| imeta("beta", &format!("b{i}"), &format!("/b/{i}"), i as i64)).collect()
        })),
    ];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    fail_beta.store(false, Ordering::Relaxed);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(2), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(sched.list_page(None, Some(50), Some(vec!["beta".into()])).total, 12);

    // Incomplete provider scan never prunes previously cached sessions.
    fail_beta.store(true, Ordering::Relaxed);
    sched.start_scan(Some(vec!["beta".into()]), true);
    assert!(wait_until(Duration::from_secs(3), || {
        let s = sched.status_snapshot();
        s.state == SessionScanState::Partial && s.providers.iter().any(|p| p.provider_id == "beta" && p.status == SessionProviderStatus::Completed)
    }));
    let beta_page = sched.list_page(None, Some(50), Some(vec!["beta".into()]));
    for i in 0..12 {
        assert!(beta_page.sessions.iter().any(|m| m.session_id == format!("b{i}")),
            "incomplete provider scan must never prune previously cached session b{i}");
    }

    // Skip a running provider then retry it.
    let sched2 = SessionTaskScheduler::with_options(
        tmp.path().join("skip-case"),
        Some(vec![
            ("alpha".into(), Arc::new(move |_st| {
                let paths = vec![PathBuf::from("/alpha/a.jsonl"); 80];
                filebox_hooks::prioritize_files(&mut paths.clone());
                for (i, _) in paths.iter().enumerate() {
                    if !filebox_hooks::before_file(Path::new("/alpha/a.jsonl")) { break; }
                    let m = imeta("alpha", &format!("alpha-{i}"), &format!("/alpha/{i}"), i as i64);
                    filebox_hooks::after_file(Some(&m), false, 64, Some(i as i64), false, 0.2);
                    std::thread::sleep(Duration::from_millis(15));
                }
                Vec::new()
            })),
            ("beta".into(), Arc::new(move |_st| (0..12).map(|i| imeta("beta", &format!("b{i}"), &format!("/b/{i}"), i as i64)).collect())),
        ]),
        fast_timings(),
        None,
    );
    sched2.start_scan(None, false);
    std::thread::sleep(Duration::from_millis(100));
    sched2.skip_provider("alpha");
    assert!(wait_until(Duration::from_secs(2), || {
        sched2.status_snapshot().providers.iter().any(|p| p.provider_id == "alpha" && p.status == SessionProviderStatus::Skipped)
    }));
    assert!(wait_until(Duration::from_secs(3), || sched2.status_snapshot().state == SessionScanState::Partial));
    assert_eq!(sched2.list_page(None, Some(50), Some(vec!["beta".into()])).total, 12);

    sched2.retry_provider("alpha");
    assert!(wait_until(Duration::from_secs(4), || {
        let s = sched2.status_snapshot();
        s.providers.iter().any(|p| p.provider_id == "alpha" && p.status == SessionProviderStatus::Completed)
            && matches!(s.state, SessionScanState::Completed | SessionScanState::Partial)
            && !s.providers.iter().any(|p| p.provider_id == "alpha" && p.status == SessionProviderStatus::Skipped)
    }), "retry for alpha should run it to completion: {:?}", sched2.status_snapshot());
}

#[test]
fn persistent_catalog_recovers_after_restart_and_skips_unchanged_files() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().join("data");
    let src_dir = tmp.path().join("sessions-src");
    std::fs::create_dir_all(&src_dir).unwrap();
    let f1 = src_dir.join("a.jsonl");
    let f2 = src_dir.join("b.jsonl");
    std::fs::write(&f1, b"hello world one\n").unwrap();
    std::fs::write(&f2, b"hello world two\n").unwrap();

    let make_scanner = |parsed: Arc<AtomicUsize>| -> ProviderScannerFn {
        let f1 = f1.clone();
        let f2 = f2.clone();
        Arc::new(move |st| {
            run_hooked_files(vec![f1.clone(), f2.clone()], &|_| false, Duration::ZERO, st, &parsed)
        })
    };

    let parsed1 = Arc::new(AtomicUsize::new(0));
    let parsed2 = Arc::new(AtomicUsize::new(0));

    {
        let s1 = SessionTaskScheduler::with_options(
            data_dir.clone(),
            Some(vec![("claude".into(), make_scanner(parsed1.clone()))]),
            fast_timings(),
            None,
        );
        s1.start_scan(None, false);
        assert!(wait_until(Duration::from_secs(3), || s1.status_snapshot().state == SessionScanState::Completed),
            "got {:?}", s1.status_snapshot());
        assert_eq!(parsed1.load(Ordering::Relaxed), 2);
        let pg = s1.list_page(None, Some(50), None);
        assert_eq!(pg.total, 2, "rows: {:?}", pg.sessions.iter().map(|m| (&m.provider_id, &m.session_id, &m.source_path)).collect::<Vec<_>>());
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let db = SessionManagerStorage::new(&data_dir).catalog_path();
        assert!(db.exists(), "session-catalog.db should exist after first scan");
        let mode = std::fs::metadata(&db).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "catalog db must be private 0600");
        let dir_mode = std::fs::metadata(db.parent().unwrap()).unwrap().permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700, "catalog dir must be private 0700");
    }

    let s2 = SessionTaskScheduler::with_options(
        data_dir.clone(),
        Some(vec![("claude".into(), make_scanner(parsed2.clone()))]),
        fast_timings(),
        None,
    );
    assert!(wait_until(Duration::from_secs(2), || s2.list_page(None, Some(50), None).total == 2),
        "cached sessions must load from disk without a scan");
    assert_eq!(parsed2.load(Ordering::Relaxed), 0, "recovery from catalog must not run scanner");
    assert_eq!(s2.status_snapshot().cache_state, "cached_unverified");

    let gen_before = s2.status_snapshot().generation;
    s2.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || {
        let s = s2.status_snapshot();
        s.generation != gen_before && s.state == SessionScanState::Completed
    }));
    assert_eq!(parsed2.load(Ordering::Relaxed), 0, "unchanged files must be skipped via catalog fingerprints");
    assert_eq!(s2.status_snapshot().unchanged, 2);

    std::fs::write(&f2, b"hello world two with appended content\n").unwrap();
    let gen2 = s2.status_snapshot().generation;
    s2.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || {
        let s = s2.status_snapshot();
        s.generation != gen2 && s.state == SessionScanState::Completed && s.processed == 2
    }), "third incremental scan status: {:?}", s2.status_snapshot());
    assert_eq!(parsed2.load(Ordering::Relaxed), 1, "non-forced scan must re-parse only modified file");
    assert_eq!(s2.status_snapshot().unchanged, 1);

    // force=true rebuilds metadata fingerprints from scratch (used by Rebuild index).
    let gen3 = s2.status_snapshot().generation;
    s2.start_scan(None, true);
    assert!(wait_until(Duration::from_secs(3), || {
        let s = s2.status_snapshot();
        s.generation != gen3 && s.state == SessionScanState::Completed
    }), "force rescan status: {:?}", s2.status_snapshot());
    assert_eq!(parsed2.load(Ordering::Relaxed), 3, "force=true re-parses all candidate files");
    assert!(f1.exists() && f2.exists());
}

#[test]
fn read_only_or_corrupt_cache_storage_degrades_to_memory_without_breaking_browsing() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().join("corrupt-case");
    let storage = SessionManagerStorage::new(&data_dir);
    std::fs::create_dir_all(storage.root_dir()).unwrap();
    std::fs::write(storage.catalog_path(), b"this is definitely not a sqlite database file at all").unwrap();
    let s = SessionTaskScheduler::with_options(
        data_dir.clone(),
        Some(vec![("p".into(), Arc::new(|_st| (0..5).map(|i| imeta("p", &format!("s{i}"), &format!("/p/{i}"), i as i64)).collect()))]),
        fast_timings(),
        None,
    );
    s.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || matches!(s.status_snapshot().state, SessionScanState::Completed | SessionScanState::Partial)));
    assert_eq!(s.list_page(None, Some(50), None).total, 5, "browsing must survive catalog corruption quarantine");

    let data_dir2 = tmp.path().join("readonly-case");
    std::fs::create_dir_all(&data_dir2).unwrap();
    std::fs::write(data_dir2.join("session_manager"), b"not a directory").unwrap();
    let s2 = SessionTaskScheduler::with_options(
        data_dir2.clone(),
        Some(vec![("p".into(), Arc::new(|_st| (0..7).map(|i| imeta("p", &format!("s{i}"), &format!("/p/{i}"), i as i64)).collect()))]),
        fast_timings(),
        None,
    );
    s2.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || matches!(s2.status_snapshot().state, SessionScanState::Completed | SessionScanState::Partial)));
    let info = s2.cache_info();
    assert_eq!(info.catalog_storage, "memory", "unwritable catalog path must fall back to memory storage");
    assert_eq!(s2.list_page(None, Some(50), None).total, 7, "memory fallback mirror must serve sessions");
    assert_eq!(s2.status_snapshot().cache_state, "memory_only");
}

#[test]
fn cache_info_clear_cache_and_env_cache_dir_keep_sources_untouched() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let cache_dir = tmp.path().join("nvme-cache");
    struct EnvGuard;
    impl Drop for EnvGuard {
        fn drop(&mut self) { unsafe { std::env::remove_var("FILEBOX_SESSION_CACHE_DIR"); } }
    }
    let _env_guard = EnvGuard;
    unsafe { std::env::set_var("FILEBOX_SESSION_CACHE_DIR", &cache_dir); }
    let data_dir = tmp.path().join("agent-data");
    let source_file = tmp.path().join("keep-source.jsonl");
    std::fs::write(&source_file, b"original session").unwrap();

    let source_path_str = source_file.to_string_lossy().to_string();
    let s = SessionTaskScheduler::with_options(
        data_dir.clone(),
        Some(vec![("p".into(), Arc::new(move |_st| (0..4).map(|i| imeta("p", &format!("s{i}"), &source_path_str, i as i64)).collect()))]),
        fast_timings(),
        None,
    );
    s.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || s.status_snapshot().state == SessionScanState::Completed));
    assert!(cache_dir.join("session-catalog.db").exists(), "configured cache dir must hold catalog DB");
    let info = s.cache_info();
    assert_eq!(info.catalog_sessions, 4);
    assert_eq!(info.cache_dir, cache_dir.to_string_lossy());

    s.clear_cache().unwrap();
    assert_eq!(s.list_page(None, Some(50), None).total, 0, "clear cache removes only Filebox metadata cache");
    unsafe { std::env::remove_var("FILEBOX_SESSION_CACHE_DIR"); }

    assert_eq!(std::fs::read(&source_file).unwrap(), b"original session");
    assert!(background_scan_enabled());
}

#[test]
fn fts_index_progress_and_clear_never_touch_transcripts_and_defaults_off() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let svc = SessionManagerService::with_data_dir(tmp.path());
    assert!(!svc.get_settings().session_content_search_enabled, "FTS must be off by default");
    let mut sset = session_manager::storage::PersistedSessionSettings::default();
    sset.provider_config_dirs.insert("dsh".into(), tmp.path().to_string_lossy().into_owned());
    session_manager::storage::global_storage().save_settings(&sset).unwrap();

    let mut paths = Vec::new();
    for (idx, tag) in ["alphauniqueterm", "betauniqueterm"].iter().enumerate() {
        let dir = tmp.path().join(format!("sessions/example/thread{idx}"));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("session.v1.jsonl");
        let line1 = serde_json::json!({"type":"user/message", "data":{"content":[{"type":"text","text":format!("topic {tag} number one")}]}});
        let line2 = serde_json::json!({"type":"user/message", "data":{"content":[{"type":"text","text":format!("reply about {tag} details")}]}});
        std::fs::write(&p, format!("{line1}\n{line2}\n")).unwrap();
        paths.push(p);
    }
    let paths_clone = paths.clone();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![("dsh".into(), Arc::new(move |_st| {
        paths_clone.iter().enumerate().map(|(i, p)| {
            imeta("dsh", &format!("dsh-{i}"), &p.to_string_lossy(), 1_700_000_000_000 + i as i64)
        }).collect()
    }))];
    let custom = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    custom.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || custom.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(custom.list_page(None, Some(50), None).total, 2);

    svc.update_settings(SessionManagerSettingsUpdate {
        session_content_search_enabled: Some(true),
    }).unwrap();

    let initial = svc.session_index_status();
    assert_eq!(initial.state.as_deref(), Some("idle"));

    svc.sync_session_index(Some(true), |_| {}).unwrap();
    assert!(wait_until(Duration::from_secs(5), || {
        let st = svc.session_index_status();
        st.state.as_deref() == Some("completed") && st.indexed_sources.unwrap_or(0) >= 2
    }), "FTS sync should complete from catalog sources: {:?}", svc.session_index_status());

    let done = svc.session_index_status();
    assert!(done.indexed_messages.unwrap_or(0) >= 4, "indexed message count tracked: {:?}", done.indexed_messages);
    assert!(done.index_bytes.unwrap_or(0) > 0);

    let hits = svc.search_session_content("betauniqueterm", None, Some(10), None).unwrap();
    assert_eq!(hits.hits.len(), 1, "search should hit the indexed dsh session body");

    let t0 = Instant::now();
    let _ = svc.control_session_index(SessionIndexControl::Pause);
    let _ = svc.control_session_index(SessionIndexControl::Resume);
    let _ = svc.control_session_index(SessionIndexControl::Cancel);
    assert!(t0.elapsed() < Duration::from_millis(100));

    assert!(svc.clear_session_index().unwrap());
    assert_eq!(svc.session_index_status().index_bytes.unwrap_or(1), 0);
    for p in &paths {
        assert!(p.exists(), "original AI session transcript must never be deleted by cache clear");
    }
    svc.update_settings(SessionManagerSettingsUpdate {
        session_content_search_enabled: Some(false),
    }).unwrap();
}
// </FILEBOX_SPECIFIC_CODE>
