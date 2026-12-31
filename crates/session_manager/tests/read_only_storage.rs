// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox-specific tests.
// <FILEBOX_SPECIFIC_CODE>
use std::fs;
use std::sync::{Mutex, MutexGuard, OnceLock};

use filebox_protocol::session_manager::{
    SessionManagerRequest, SessionManagerResponse, SessionManagerSettingsUpdate,
};
use session_manager::session_manager as core_session;
use session_manager::storage::{global_storage, set_global_storage, SessionManagerStorage};
use session_manager::SessionManagerService;

fn serial_guard() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

#[test]
fn storage_and_settings_live_under_filebox_data_dir() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let svc = SessionManagerService::with_data_dir(tmp.path());
    set_global_storage(SessionManagerStorage::new(tmp.path()));

    assert_eq!(global_storage().root_dir(), tmp.path().join("session_manager"));
    let index_path = global_storage().index_path();
    assert!(index_path.starts_with(tmp.path().join("session_manager")));
    assert!(!index_path.to_string_lossy().contains(".cc-switch"));

    let updated = svc
        .update_settings(SessionManagerSettingsUpdate {
            session_content_search_enabled: Some(true),
        })
        .unwrap();
    assert!(updated.session_content_search_enabled);
    assert!(tmp.path().join("session_manager/settings.json").is_file());

    let reloaded = SessionManagerStorage::new(tmp.path()).load_settings();
    assert!(reloaded.session_content_search_enabled);
}

#[test]
fn pages_share_the_source_fingerprint_until_a_same_count_rewrite() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let svc = SessionManagerService::with_data_dir(tmp.path());
    let mut settings = session_manager::storage::PersistedSessionSettings::default();
    settings.provider_config_dirs.insert("dsh".into(), tmp.path().to_string_lossy().into_owned());
    global_storage().save_settings(&settings).unwrap();
    let dir = tmp.path().join("sessions/example/thread");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("session.v1.jsonl");
    let message = |text: &str| serde_json::json!({
        "type":"user/message", "data":{"content":[{"type":"text","text":text}]}
    });
    let write = |tail: &str| {
        fs::write(&path, format!("{}\n{}\n", message(&"a".repeat(65536)), message(tail))).unwrap();
    };
    let page = |cursor| svc.get_session_transcript_page("dsh", path.to_str().unwrap(),
        Some(cursor), Some(65536), None).unwrap();
    write("old");
    let first = page(0);
    assert_eq!(first.next_cursor, 1);
    assert!(first.snapshot.is_some());
    assert_eq!(first.snapshot, page(1).snapshot);
    write("a changed message");
    let replacement = page(1);
    assert_eq!(first.total, replacement.total);
    assert_ne!(first.snapshot, replacement.snapshot);
}

#[test]
fn disable_clears_only_the_filebox_index_without_a_second_browser_request() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let svc = SessionManagerService::with_data_dir(tmp.path());
    let storage = global_storage();
    storage.ensure_root_dir().unwrap();
    let source = tmp.path().join("native.jsonl");
    fs::write(&source, b"keep").unwrap();
    for suffix in ["", "-wal", "-shm"] {
        fs::write(storage.root_dir().join(format!("session-index.db{suffix}")), b"index").unwrap();
    }
    let saved = svc.update_settings(SessionManagerSettingsUpdate {
        session_content_search_enabled: Some(false),
    }).unwrap();
    assert!(saved.index_cleared);
    assert!(!svc.get_settings().session_content_search_enabled);
    assert_eq!(fs::read_dir(storage.root_dir()).unwrap().count(), 1);
    assert!(storage.settings_path().is_file());
    assert_eq!(fs::read(source).unwrap(), b"keep");
}

#[test]
fn malformed_settings_are_not_overwritten_on_update_or_sync() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let svc = SessionManagerService::with_data_dir(tmp.path());
    let storage = global_storage();
    storage.ensure_root_dir().unwrap();
    fs::write(storage.settings_path(), b"{unfinished").unwrap();
    assert!(svc.update_settings(SessionManagerSettingsUpdate {
        session_content_search_enabled: Some(true),
    }).is_err());
    assert!(svc.sync_session_index(Some(true), |_| {}).is_err());
    assert_eq!(fs::read(storage.settings_path()).unwrap(), b"{unfinished");
}

#[test]
fn session_deletion_is_rejected_and_files_stay_untouched() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let fixture = tmp.path().join("keep.jsonl");
    fs::write(&fixture, b"{\"role\":\"user\"}\n").unwrap();
    let path_str = fixture.to_string_lossy().to_string();

    let single = core_session::delete_session("codex", "any-session", &path_str);
    assert!(single.is_err());
    assert!(fixture.exists(), "read-only session_manager must never delete files");

    let batch = core_session::delete_sessions(&[core_session::DeleteSessionRequest {
        provider_id: "codex".to_string(),
        session_id: "any-session".to_string(),
        source_path: path_str,
    }]);
    assert_eq!(batch.len(), 1);
    assert!(!batch[0].success);
    assert!(fixture.exists());
}

#[test]
fn export_markdown_is_pure_and_protocol_envelopes_roundtrip() {
    let _guard = serial_guard();
    let tmp = tempfile::tempdir().unwrap();
    let svc = SessionManagerService::with_data_dir(tmp.path());

    let exported = svc.export_session_markdown("../../escape.md", "# Hello\n");
    assert_eq!(exported.content, "# Hello\n");
    assert!(!exported.file_name.contains('/'));
    assert!(!exported.file_name.contains('\\'));
    assert!(exported.file_name.ends_with(".md"));

    let resp = svc.handle_request(SessionManagerRequest::UpdateSettings {
        settings: SessionManagerSettingsUpdate {
            session_content_search_enabled: Some(true),
        },
    });
    match resp {
        SessionManagerResponse::Settings { settings } => assert!(settings.session_content_search_enabled),
        other => panic!("unexpected response: {:?}", other),
    }
    let resp = svc.handle_request(SessionManagerRequest::GetSettings);
    assert!(matches!(resp, SessionManagerResponse::Settings { settings } if settings.session_content_search_enabled));

    let root_entries: Vec<_> = fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(root_entries.len(), 1);
    assert_eq!(root_entries[0].to_string_lossy(), "session_manager");
}
// </FILEBOX_SPECIFIC_CODE>
