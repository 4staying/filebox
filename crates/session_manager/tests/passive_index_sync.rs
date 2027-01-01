// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox-specific tests.
// <FILEBOX_SPECIFIC_CODE>
use std::fs;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use filebox_protocol::session_manager::SessionManagerSettingsUpdate;
use session_manager::storage::{global_storage, set_global_storage, SessionManagerStorage};
use session_manager::SessionManagerService;

fn serial_guard() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn sidecar_exists(path: &std::path::Path) -> bool {
    path.exists()
        || path.with_extension("db-wal").exists()
        || path.with_extension("db-shm").exists()
        || std::path::PathBuf::from(format!("{}-wal", path.display())).exists()
        || std::path::PathBuf::from(format!("{}-shm", path.display())).exists()
}

#[test]
fn passive_sync_never_opens_sqlite_or_starts_indexing() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let svc = SessionManagerService::with_data_dir(tmp.path());
    let index_db = global_storage().index_path();

    // Enabling the setting in the background must not start an index build by itself.
    svc.update_settings(SessionManagerSettingsUpdate {
        session_content_search_enabled: Some(true),
    })
    .unwrap();
    assert!(!sidecar_exists(&index_db), "updating settings must not create the FTS SQLite DB");

    for _ in 0..5 {
        let status = svc.sync_session_index(None, |_| {}).unwrap();
        assert!(!status.running);
        assert_ne!(status.state.as_deref(), Some("indexing"));
        assert!(!sidecar_exists(&index_db), "passive sync must never open or create the FTS SQLite DB");
    }
}

#[test]
fn explicit_enable_still_builds_index_once() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    set_global_storage(SessionManagerStorage::new(tmp.path()));
    let svc = SessionManagerService::with_data_dir(tmp.path());
    let index_db = global_storage().index_path();

    // Feed an explicit empty source list so this test never scans real user dirs.
    session_manager::session_manager::search::set_sync_context(
        Some(std::sync::Arc::new(|| (Vec::new(), Vec::new()))),
        None,
    );
    svc.sync_session_index(Some(true), |_| {}).unwrap();
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        if index_db.exists() && svc.session_index_status().state.as_deref() == Some("completed") {
            fs::metadata(&index_db).unwrap();
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("explicit enable should build the index: {:?}", svc.session_index_status());
}
// </FILEBOX_SPECIFIC_CODE>
