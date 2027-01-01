// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox adversarial review regression tests.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Regression tests for bugs found during the full code review:
//! - progressive commit must flush batches before pruning so finished providers never vanish mid-scan
//! - Clear local cache is serialized with coordinator and never resurrects late worker rows
//! - idle Cancel is a no-op (no sticky cancel_requested or phantom Cancelling state)
//! - failed catalog writes never authorize pruning previously committed rows
//! - post-processed streamed titles (Codex external titles) reach catalog without wiping fingerprints
//! - mirror budget overflow preserves true counts and collision-free sort keys

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use filebox_protocol::session_manager::{SessionProviderStatus, SessionScanState};
use session_manager::catalog::{CatalogRecord, CatalogStore};
use session_manager::filebox_hooks;
use session_manager::scheduler::{ProviderScannerFn, ScanTimings, SessionTaskScheduler};
use session_manager::session_manager::providers::utils::ScanStatus;
use session_manager::session_manager::SessionMeta as InternalMeta;
use session_manager::storage::{set_global_storage, SessionManagerStorage};

fn serial_guard() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn fast_timings() -> ScanTimings {
    ScanTimings {
        slow_after: Duration::from_secs(5),
        waiting_storage_after: Duration::from_secs(20),
        quarantine_after: Duration::from_secs(30),
        tick: Duration::from_millis(15),
    }
}

fn meta(provider: &str, id: &str, path: &str, ts: i64) -> InternalMeta {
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
        std::thread::sleep(Duration::from_millis(15));
    }
    cond()
}

fn wire_meta(provider: &str, id: &str, path: &str, ts: i64) -> filebox_protocol::session_manager::SessionMeta {
    filebox_protocol::session_manager::SessionMeta {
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

fn run_files_hooked(files: Vec<PathBuf>, status: &mut ScanStatus, parsed: &AtomicUsize) -> Vec<InternalMeta> {
    let mut paths = files;
    filebox_hooks::prioritize_files(&mut paths);
    let mut out = Vec::new();
    for path in paths {
        if !filebox_hooks::before_file(&path) {
            status.incomplete = true;
            break;
        }
        let Ok(mfs) = std::fs::metadata(&path) else { continue; };
        let len = mfs.len();
        let mtime = filebox_hooks::mtime_ns(mfs.modified().ok());
        if let Some(hit) = filebox_hooks::fingerprint_for(&path, len, mtime) {
            filebox_hooks::after_file(Some(&hit), true, len, mtime, false, 0.5);
            out.push(hit);
            continue;
        }
        parsed.fetch_add(1, Ordering::Relaxed);
        let id = path.file_stem().unwrap().to_string_lossy().to_string();
        let m = meta("claude", &id, &path.to_string_lossy(), 1_700_000_000_000);
        filebox_hooks::after_file(Some(&m), false, len, mtime, false, 0.5);
        out.push(m);
    }
    filebox_hooks::flush_buffer();
    out
}

#[test]
fn finished_provider_rows_commit_and_stay_visible_while_slow_provider_still_scanning() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let b_done = Arc::new(AtomicBool::new(false));
    let b_done_c = b_done.clone();
    let a_items: Vec<InternalMeta> = (0..120).map(|i| meta("claude", &format!("a-{i:03}"), &format!("/src/a-{i:03}.jsonl"), 1_700_000_100_000 + i as i64)).collect();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![
        ("claude".into(), Arc::new(move |_st| a_items.clone())),
        ("codex".into(), Arc::new(move |_st| {
            // Simulate a slow provider that takes ~1.5s without emitting hook progress.
            for _ in 0..60 {
                std::thread::sleep(Duration::from_millis(25));
            }
            b_done_c.store(true, Ordering::Relaxed);
            vec![meta("codex", "slow-b-1", "/src/slow-b-1.jsonl", 1_700_000_000_000)]
        })),
    ];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    // Provider A must be committed AND survive its own incremental prune while B is still running.
    let visible_early = wait_until(Duration::from_secs(1), || {
        let page = sched.list_page(None, Some(200), Some(vec!["claude".into()]));
        page.total == 120
    });
    assert!(visible_early, "provider A rows not committed progressively before run end");
    assert!(!b_done.load(Ordering::Relaxed), "test expects A to finish well before slow B");
    // Cross at least one full 500ms prune tick while A is marked clean-finished and B is still running.
    std::thread::sleep(Duration::from_millis(600));
    let during = sched.list_page(None, Some(200), Some(vec!["claude".into()]));
    assert_eq!(during.total, 120, "provider A cached rows disappeared during its prune window mid-run: {:?}", during);
    let p_a = sched.status_snapshot().providers.into_iter().find(|p| p.provider_id == "claude").unwrap();
    assert_eq!(p_a.status, SessionProviderStatus::Completed);

    assert!(wait_until(Duration::from_secs(5), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(sched.list_page(None, Some(200), None).total, 121);
}

#[test]
fn clear_cache_mid_scan_never_resurrects_rows_and_resets_cleanly() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let items: Vec<InternalMeta> = (0..240).map(|i| meta("claude", &format!("c-{i:03}"), &format!("/src/c-{i:03}.jsonl"), 1_700_000_000_000 + i as i64)).collect();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![
        ("claude".into(), Arc::new(move |_st| items.clone())),
        ("codex".into(), Arc::new(move |_st| {
            // Slow cooperative scanner emitting stragglers that would previously repopulate after clear.
            let dummy = PathBuf::from("/tmp");
            for i in 0..40 {
                if !filebox_hooks::before_file(&dummy) { break; }
                filebox_hooks::after_file(Some(&meta("codex", &format!("late-{i}"), &format!("/src/late-{i}.jsonl"), 1_700_000_000_000)), false, 10, None, false, 1.0);
                std::thread::sleep(Duration::from_millis(15));
            }
            Vec::new()
        })),
    ];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(2), || sched.list_page(None, Some(50), None).total > 0 || sched.status_snapshot().state == SessionScanState::Completed));
    sched.clear_cache().expect("clear_cache must succeed");
    assert_eq!(sched.list_page(None, Some(50), None).total, 0, "catalog must be empty immediately after clear");
    assert_eq!(sched.status_snapshot().state, SessionScanState::Idle, "cleared scheduler returns to clean Idle: {:?}", sched.status_snapshot());

    // Let lingering workers exit, drop buffers and run further coordinator ticks.
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(sched.list_page(None, Some(50), None).total, 0, "late worker events must never resurrect cleared rows");
    let snap = sched.status_snapshot();
    assert_eq!(snap.indexed, 0, "indexed count must stay 0 after clear");
    assert_eq!(snap.cache_state, "empty");

    // A fresh scan after clear runs normally.
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(5), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(sched.list_page(None, Some(500), Some(vec!["claude".into()])).total, 240);
    assert_eq!(sched.list_page(None, Some(500), None).total, 280);
}

#[test]
fn idle_cancel_is_noop_and_next_scans_run_normally() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let scanners: Vec<(String, ProviderScannerFn)> = vec![
        ("claude".into(), Arc::new(|_st| vec![meta("claude", "one", "/src/one.jsonl", 1_700_000_000_000)])),
    ];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    let s0 = sched.cancel();
    assert_eq!(s0.state, SessionScanState::Idle, "idle cancel must not publish Cancelling");
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || sched.status_snapshot().state == SessionScanState::Completed));
    let after_done = sched.cancel();
    assert_eq!(after_done.state, SessionScanState::Completed, "cancel after Completed must not stick as Cancelling");
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || {
        let s = sched.status_snapshot();
        s.state == SessionScanState::Completed && s.processed == 1
    }));
}

#[test]
fn catalog_write_failure_never_prunes_previously_committed_rows() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let data_dir = tmp.path().to_path_buf();
    let use_second_set = Arc::new(AtomicBool::new(false));
    let flag_c = use_second_set.clone();
    let set_a: Vec<InternalMeta> = (0..30).map(|i| meta("claude", &format!("old-{i:02}"), &format!("/src/old-{i:02}.jsonl"), 1_700_000_000_000)).collect();
    let set_b: Vec<InternalMeta> = (0..30).map(|i| meta("claude", &format!("new-{i:02}"), &format!("/src/new-{i:02}.jsonl"), 1_700_000_000_000)).collect();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![
        ("claude".into(), Arc::new(move |_st| {
            if flag_c.load(Ordering::Relaxed) { set_b.clone() } else { set_a.clone() }
        })),
    ];
    let sched = SessionTaskScheduler::with_options(data_dir.clone(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || sched.status_snapshot().state == SessionScanState::Completed));
    assert_eq!(sched.list_page(None, Some(50), None).total, 30);

    // Hold an EXCLUSIVE SQLite lock so coordinator upsert_batch times out (busy_timeout 2s).
    let db_path = SessionManagerStorage::new(&data_dir).catalog_path();
    let locker = rusqlite::Connection::open(&db_path).unwrap();
    locker.execute_batch("PRAGMA busy_timeout = 100; BEGIN EXCLUSIVE;").unwrap();
    use_second_set.store(true, Ordering::Relaxed);
    sched.start_scan(None, false);
    let finished = wait_until(Duration::from_secs(10), || {
        let s = sched.status_snapshot();
        matches!(s.state, SessionScanState::Partial | SessionScanState::Completed) && s.completed_at.is_some()
    });
    assert!(finished, "scan should finish in partial state after busy write failure: {:?}", sched.status_snapshot());
    let end_state = sched.status_snapshot();
    assert_eq!(end_state.state, SessionScanState::Partial, "failed batch commits must surface Partial: {:?}", end_state);
    assert!(end_state.error.is_some(), "commit warning should be surfaced");
    locker.execute_batch("COMMIT;").unwrap();
    drop(locker);

    std::thread::sleep(Duration::from_millis(150));
    let page = sched.list_page(None, Some(50), None);
    assert_eq!(page.total, 30, "all 30 previously committed rows must survive failed replacement write");
    assert!(page.sessions.iter().all(|m| m.session_id.starts_with("old-")), "only old committed rows expected: {:?}", page.sessions.iter().map(|m| &m.session_id).collect::<Vec<_>>());
}

#[test]
fn streamed_post_processed_titles_sync_without_wiping_fingerprints() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let dir = tmp.path().join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let files: Vec<PathBuf> = (0..5).map(|i| {
        let p = dir.join(format!("rollout-{i}.jsonl"));
        std::fs::write(&p, b"{\"type\":\"user\"}\n").unwrap();
        p
    }).collect();
    let files_c = files.clone();
    let parsed = Arc::new(AtomicUsize::new(0));
    let parsed_c = parsed.clone();
    let scanners: Vec<(String, ProviderScannerFn)> = vec![
        ("claude".into(), Arc::new(move |st| {
            let mut metas = run_files_hooked(files_c.clone(), st, &parsed_c);
            // Like Codex thread_titles: external title overrides applied AFTER scan_with_status.
            for m in &mut metas {
                m.title = Some(format!("External title {}", m.session_id));
            }
            metas
        })),
    ];
    let sched = SessionTaskScheduler::with_options(tmp.path().to_path_buf(), Some(scanners), fast_timings(), None);
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || sched.status_snapshot().state == SessionScanState::Completed));
    let p1 = sched.list_page(None, Some(50), None);
    assert_eq!(p1.total, 5);
    assert!(p1.sessions.iter().all(|m| m.title.as_deref().unwrap_or("").starts_with("External title ")), "post-processed titles must reach catalog: {:?}", p1.sessions.iter().map(|m| &m.title).collect::<Vec<_>>());

    // Second non-forced scan must still hit size/mtime fingerprints (CASE guard preserved them).
    sched.start_scan(None, false);
    assert!(wait_until(Duration::from_secs(3), || {
        let s = sched.status_snapshot();
        s.state == SessionScanState::Completed && s.unchanged == 5
    }), "second scan must skip all 5 unchanged files via fingerprints: {:?}", sched.status_snapshot());
    assert_eq!(parsed.load(Ordering::Relaxed), 5, "no file should be re-parsed on second fingerprint-matched scan");
    assert_eq!(sched.list_page(None, Some(50), None).total, 5, "prune must keep all 5 refreshed rows");
}

#[test]
fn mirror_budget_overflow_keeps_full_count_and_collision_free_keys() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let store = CatalogStore::new(tmp.path().join("session-catalog.db"), 2048);
    let mut batch = Vec::new();
    // Colliding legacy SortKey pair ("a","b:c") vs ("a:b","c") at identical timestamps.
    batch.push(CatalogRecord { meta: wire_meta("claude", "a", "b:c", 1_700_000_000_000), source_size: 10, source_mtime_ns: Some(1), index_state: "valid".into(), error_state: None });
    batch.push(CatalogRecord { meta: wire_meta("claude", "a:b", "c", 1_700_000_000_000), source_size: 10, source_mtime_ns: Some(1), index_state: "valid".into(), error_state: None });
    for i in 0..38 {
        batch.push(CatalogRecord { meta: wire_meta("claude", &format!("s-{i:02}"), &format!("/src/s-{i:02}.jsonl"), 1_700_000_000_000 - i as i64), source_size: 10, source_mtime_ns: Some(1), index_state: "valid".into(), error_state: None });
    }
    store.upsert_batch(10, &batch).unwrap();
    assert_eq!(store.count(), 40, "count() must report full catalog count even when mirror exceeds byte budget");

    let mut collected = Vec::new();
    for offset in [0, 15, 30] {
        let (rows, total) = store.page_from_memory(offset, 15, None);
        assert_eq!(total, 40);
        collected.extend(rows.into_iter().map(|m| (m.session_id, m.source_path.unwrap_or_default())));
    }
    collected.sort();
    collected.dedup();
    assert_eq!(collected.len(), 40, "pages must not drop or duplicate colliding sort keys");
    assert!(collected.contains(&("a".to_string(), "b:c".to_string())));
    assert!(collected.contains(&("a:b".to_string(), "c".to_string())));
}

#[test]
fn cache_dir_env_never_moves_agy_root_or_chmods_existing_dir() {
    let _g = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let cache_dir = tmp.path().join("existing-cache");
    std::fs::create_dir_all(&cache_dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&cache_dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    unsafe { std::env::set_var("FILEBOX_SESSION_CACHE_DIR", &cache_dir); }
    let storage = SessionManagerStorage::new(tmp.path());
    assert_eq!(storage.index_path(), cache_dir.join("session-index.db"));
    assert_eq!(session_manager::config::get_app_config_dir(), storage.root_dir());
    assert_ne!(session_manager::config::get_app_config_dir(), cache_dir);
    session_manager::fs_probe::create_private_dir(&cache_dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&cache_dir).unwrap().permissions().mode() & 0o777, 0o755,
            "pre-existing cache dir permissions must not be forcibly chmodded");
    }
    unsafe { std::env::remove_var("FILEBOX_SESSION_CACHE_DIR"); }
}
// </FILEBOX_SPECIFIC_CODE>
