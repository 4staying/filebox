use super::*;
use SwitchboardAction::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

use crate::resources::ResourceManager;

async fn save(manager: &mut ResourceManager, value: Box<serde_json::value::RawValue>) -> Result<(), String> {
    let (done, response) = oneshot::channel();
    manager.save_wiring(
        WiringChange { value, done }, Arc::new(false.into()), tokio::time::Instant::now() + Duration::from_secs(20),
        Arc::new(Semaphore::new(1)).try_acquire_owned().unwrap(), std::future::pending(),
    ).await;
    manager.finish_save().await;
    response.await.unwrap()
}

async fn load(dir: &tempfile::TempDir, trusted: TrustedPorts) -> (Board, mpsc::Sender<WiringChange>) {
    let mut manager = ResourceManager::new(dir.path().into());
    let board = Board::load(manager.config.switchboard.clone(), trusted).await.unwrap();
    let (tx, mut rx) = mpsc::channel::<WiringChange>(1);
    tokio::spawn(async move {
        while let Some(change) = rx.recv().await {
            let _ = change.done.send(save(&mut manager, change.value).await);
        }
    });
    (board, tx)
}

async fn local() -> TcpListener {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap()
}

#[cfg(unix)]
#[tokio::test]
async fn state_updates_keep_existing_links_and_file_permissions() {
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent_state.json");
    let backing = dir.path().join("existing.json");
    let mut manager = ResourceManager::new(dir.path().into());
    std::fs::rename(&path, &backing).unwrap();
    symlink(&backing, &path).unwrap();
    let inode = std::fs::metadata(&backing).unwrap().ino();
    manager.apply_desired(1, vec![]).unwrap();
    assert!(path.is_symlink());
    assert_eq!(std::fs::metadata(&path).unwrap().ino(), inode);
    assert_eq!(ResourceManager::new(dir.path().into()).resource_revision(), 1);
    let wiring = serde_json::json!({"revision": 1, "outlets": []});
    save(&mut manager, serde_json::value::to_raw_value(&wiring).unwrap()).await.unwrap();
    assert!(path.is_symlink());
    assert_eq!(ResourceManager::new(dir.path().into()).config.switchboard.unwrap().get(), wiring.to_string());
    assert_eq!(std::fs::metadata(&backing).unwrap().mode() & 0o777, 0o600);

    std::fs::set_permissions(&backing, std::fs::Permissions::from_mode(0o400)).unwrap();
    let before = std::fs::read(&backing).unwrap();
    let edit = serde_json::value::to_raw_value(&serde_json::json!({"revision": 2, "outlets": []})).unwrap();
    assert!(save(&mut manager, edit).await.is_err());
    assert!(path.is_symlink() && std::fs::read(&backing).unwrap() == before);
    if std::fs::OpenOptions::new().write(true).open(&backing).is_err() {
        let bytes = std::fs::read(&backing).unwrap();
        assert!(manager.apply_forwards_desired(1, vec![]).is_err());
        assert!(path.is_symlink());
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }
}

#[cfg(unix)]
#[test]
fn revocation_survives_a_restart_in_a_nonwritable_directory() {
    use filebox_protocol::resources::RootConfig;
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let mut manager = ResourceManager::new(dir.path().into());
    manager.apply_desired(1, vec![RootConfig {
        name: "reports".into(), path: dir.path().display().to_string(),
        enabled: true, pinned_folders: vec![],
    }]).unwrap();
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
    let result = manager.apply_desired(2, vec![]);
    let forwards = manager.apply_forwards_desired(1, vec![]);
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    result.unwrap();
    let restarted = ResourceManager::new(dir.path().into());
    assert!(restarted.roots().is_empty());
    assert_eq!(restarted.resource_revision(), 2);
    forwards.unwrap();
    assert_eq!(restarted.config.forwards_revision, 1);
}

#[cfg(unix)]
#[test]
fn startup_does_not_replace_an_inaccessible_state_file() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent_state.json");
    let mut manager = ResourceManager::new(dir.path().into());
    manager.apply_desired(17, vec![]).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0)).unwrap();
    let _ = ResourceManager::new(dir.path().into());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
}

async fn exchange(stream: &mut TcpStream, peer: &mut TcpStream, data: &[u8]) {
    stream.write_all(data).await.unwrap();
    let mut bytes = vec![0; data.len()];
    peer.read_exact(&mut bytes).await.unwrap();
    assert_eq!(bytes, data);
}

#[tokio::test]
async fn agent_state_keeps_identity_and_independent_revisions_during_concurrent_edits() {
    use filebox_protocol::forwards::ForwardConfig;
    use filebox_protocol::resources::{CollectionConfig, RootConfig};

    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path().to_path_buf();
    let path = data_dir.join("agent_state.json");
    let mut manager = ResourceManager::new(data_dir.clone());
    let id = manager.agent_id().to_owned();
    manager.trusted_ports = TrustedPorts::parse("9000-9010").unwrap();
    let original = std::fs::read(&path).unwrap();
    let mut board = Board::load(manager.config.switchboard.clone(), manager.trusted_ports.clone()).await.unwrap();
    let (tx, mut rx) = mpsc::channel::<WiringChange>(1);
    assert_eq!(std::fs::read(&path).unwrap(), original);
    // Exercise each ordering through the same ResourceManager. Submit
    // resource updates between binding a socket and committing the edit.
    let resources = tokio::spawn(async move {
        for revision in 1..=8 {
            let first = rx.recv().await.unwrap();
            first.done.send(save(&mut manager, first.value).await).unwrap();
            let second = rx.recv().await.unwrap();
            manager.apply_desired(revision, vec![RootConfig {
                name: "root".into(), path: data_dir.display().to_string(), enabled: true,
                pinned_folders: vec![format!("/folder-{revision}")],
            }]).unwrap();
            manager.apply_collections_desired(revision, vec![CollectionConfig {
                name: format!("collection-{revision}"), items: vec![],
            }]).unwrap();
            manager.apply_forwards_desired(revision, vec![ForwardConfig {
                port: 9000, name: format!("app-{revision}"), keep_prefix: true, trusted: false,
            }]).unwrap();
            second.done.send(save(&mut manager, second.value).await).unwrap();
        }
        let last = rx.recv().await.unwrap();
        last.done.send(save(&mut manager, last.value).await).unwrap();
    });
    board.apply(&tx, Reserve { port: None, target: None }).await.unwrap();
    let port = board.outlets[0].port;
    for target in 3001..=3016 {
        board.apply(&tx, Connect { port, target }).await.unwrap();
    }
    resources.await.unwrap();
    drop(board);
    tokio::task::yield_now().await;

    let entries: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().path()).collect();
    assert_eq!(entries, [path.clone()]);
    assert!(!std::fs::read_to_string(&path).unwrap().contains("trusted_ports"));
    let manager = ResourceManager::new(dir.path().into());
    assert_eq!(manager.agent_id(), id);
    assert_eq!(manager.resource_revision(), 8);
    assert_eq!(manager.roots()[0].pinned_folders, ["/folder-8"]);
    assert_eq!(manager.collections_revision(), 8);
    assert_eq!(manager.collections()[0].name, "collection-8");
    assert_eq!(manager.config.forwards_revision, 8);
    assert_eq!(manager.config.forwards[0].name, "app-8");
    assert!(manager.config.forwards[0].keep_prefix);
    let (mut board, tx) = load(&dir, TrustedPorts::default()).await;
    assert_eq!(board.revision, 17);
    assert_eq!(board.outlets[0].port, port);
    assert_eq!(board.outlets[0].wire().target, Some(3016));
    board.apply(&tx, Release { port }).await.unwrap();
    let (empty, _) = load(&dir, TrustedPorts::default()).await;
    assert_eq!(empty.revision, 18);
    assert!(empty.outlets.is_empty());
}

#[tokio::test]
async fn stale_manager_cannot_restore_a_disconnected_route_even_on_retry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent_state.json");
    let mut current = ResourceManager::new(dir.path().into());
    let service = local().await;
    let outlet = local().await.local_addr().unwrap().port();
    let target = Some(service.local_addr().unwrap().port());
    let wiring = |revision, target: Option<u16>| serde_json::value::to_raw_value(&Saved {
        revision, outlets: vec![Wire { port: outlet, target }],
    }).unwrap();
    save(&mut current, wiring(1, target)).await.unwrap();
    let mut stale = ResourceManager::new(dir.path().into());
    let (mut running, changes) = load(&dir, Default::default()).await;
    save(&mut current, wiring(2, None)).await.unwrap();
    let disconnected = std::fs::read(&path).unwrap();
    for _ in 0..2 {
        let edit = Reserve { port: None, target: None };
        assert!(running.apply(&changes, edit).await.is_err());
        assert_eq!(running.revision, 1);
        assert_eq!(running.outlets.len(), 1);
    }
    drop(running);
    assert!(stale.apply_desired(1, vec![]).is_err());
    assert!(stale.apply_collections_desired(1, vec![]).is_err());
    assert!(stale.apply_forwards_desired(1, vec![]).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), disconnected);
    let (board, _) = load(&dir, Default::default()).await;
    assert_eq!(board.revision, 2);
    assert_eq!(board.outlets[0].wire().target, None);
}

#[tokio::test]
async fn duplicate_wiring_never_resets_the_agent_or_activates_an_ambiguous_route() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent_state.json");
    let port = local().await.local_addr().unwrap().port();
    let valid = format!(r#"{{"revision":2,"outlets":[{{"port":{port},"target":3030}}]}}"#);
    for (first, second) in [("null", "null"), ("null", valid.as_str()), (valid.as_str(), "null")] {
        let text = format!(r#"{{
            "agent_id":"keep","resource_revision":17,"roots":[{{"name":"docs","path":"/","enabled":true,"pinned_folders":["/x"]}}],
            "collections_revision":3,"collections":[{{"name":"set","items":[]}}],
            "forwards_revision":7,"forwards":[{{"name":"app","port":3090}}],
            "switchboard":{first},"switchboard":{second}
        }}"#);
        std::fs::write(&path, &text).unwrap();
        let mut manager = ResourceManager::new(dir.path().into());
        assert_eq!(manager.agent_id(), "keep");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        let board = Board::load(manager.config.switchboard.clone(), Default::default()).await;
        assert!(board.is_err() || board.unwrap().outlets.is_empty());
        manager.apply_desired(18, manager.roots().to_vec()).unwrap();
        let state = ResourceManager::new(dir.path().into()).config;
        assert_eq!(state.agent_id, "keep");
        assert_eq!((state.resource_revision, state.collections_revision, state.forwards_revision), (18, 3, 7));
        assert_eq!(state.roots[0].pinned_folders, ["/x"]);
        assert_eq!(state.collections[0].name, "set");
        assert_eq!(state.forwards[0].port, 3090);
    }
}

#[tokio::test]
async fn unreadable_wiring_values_do_not_reset_or_replace_other_resources() {
    use crate::config_store::PersistedConfig;
    for invalid in [r#"{"revision":1e400,"outlets":[]}"#.to_string(), format!("{}1{}", "[".repeat(135), "]".repeat(135))] {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("agent_state.json");
        let mut cfg = PersistedConfig::new("keep-identity".into());
        cfg.resource_revision = 17;
        cfg.roots.push(filebox_protocol::resources::RootConfig {
            name: "reports".into(), path: dir.path().display().to_string(), enabled: true, pinned_folders: vec!["/x".into()],
        });
        cfg.forwards_revision = 7;
        cfg.forwards.push(filebox_protocol::forwards::ForwardConfig {
            name: "app".into(), port: 3090, keep_prefix: true, trusted: false,
        });
        cfg.collections_revision = 3;
        cfg.collections.push(filebox_protocol::resources::CollectionConfig { name: "reports".into(), items: vec![] });
        let mut text = serde_json::to_string(&cfg).unwrap();
        text.pop();
        text.push_str(&format!(",\"switchboard\":{invalid}}}"));
        std::fs::write(&state, &text).unwrap();
        let mut manager = ResourceManager::new(dir.path().into());
        assert_eq!(manager.agent_id(), "keep-identity");
        assert_eq!(std::fs::read_to_string(&state).unwrap(), text);
        assert!(Board::load(manager.config.switchboard.clone(), TrustedPorts::default()).await.is_err());
        manager.apply_desired(18, cfg.roots).unwrap();
        let restarted = ResourceManager::new(dir.path().into());
        assert_eq!(restarted.agent_id(), "keep-identity");
        assert_eq!(restarted.resource_revision(), 18);
        assert_eq!(restarted.roots()[0].pinned_folders, ["/x"]);
        assert_eq!(restarted.collections()[0].name, "reports");
        assert_eq!(restarted.config.forwards, cfg.forwards);
        assert!(std::fs::read_to_string(&state).unwrap().contains(&invalid));
    }
}

#[tokio::test]
async fn malformed_wiring_cannot_reset_the_agent_or_block_resource_updates() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("agent_state.json");
    for bad in [
        serde_json::json!({"outlets": "invalid"}),
        serde_json::json!({"revision": 1, "outlets": [{"port": 5000}, {"port": 5000}]}),
        serde_json::json!({"revision": 1, "outlets": [{"port": 5000, "target": 5000}]}),
    ] {
        let state = serde_json::json!({
            "agent_id": "stable", "resource_revision": 23, "roots": [],
            "forwards_revision": 7, "forwards": [{"port": 9000, "name": "old"}],
            "switchboard": bad,
        });
        std::fs::write(&file, state.to_string()).unwrap();
        let mut manager = crate::resources::ResourceManager::new(dir.path().into());
        assert!(Board::load(manager.config.switchboard.clone(), TrustedPorts::default()).await.is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), state.to_string());
        assert_eq!(manager.agent_id(), "stable");
        assert_eq!(manager.resource_revision(), 23);
        assert_eq!(manager.config.forwards[0].port, 9000);
        manager.apply_desired(24, vec![]).unwrap();
        let disk: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(disk["switchboard"], bad);
        assert_eq!(disk["resource_revision"], 24);
    }
}

#[tokio::test]
async fn rewiring_and_unplugging_preserve_live_sessions_and_reservation() {
    timeout(Duration::from_secs(5), async {
        let dir = tempfile::tempdir().unwrap();
        let (mut board, tx) = load(&dir, TrustedPorts::default()).await;
        let first = local().await;
        let second = local().await;
        let first_port = first.local_addr().unwrap().port();
        let second_port = second.local_addr().unwrap().port();
        // The final assertion rebinds this exact port after release. Other
        // tests are concurrently reserving the first free automatic outlet.
        let port = local().await.local_addr().unwrap().port();
        board.apply(&tx, Reserve { port: Some(port), target: Some(first_port) }).await.unwrap();
        let addr = (Ipv4Addr::LOCALHOST, port);
        let mut old = TcpStream::connect(addr).await.unwrap();
        let (mut a, _) = first.accept().await.unwrap();
        board.apply(&tx, Connect { port, target: second_port }).await.unwrap();
        let mut new = TcpStream::connect(addr).await.unwrap();
        let (mut b, _) = second.accept().await.unwrap();
        exchange(&mut old, &mut a, b"old").await;
        exchange(&mut new, &mut b, b"new").await;
        let state = board.handle(&tx, None).await.unwrap();
        let s = &state.outlets[0];
        assert_eq!((s.active, s.previous, s.total, s.bytes_up), (2, 1, 2, 6));
        assert_eq!(s.reachable, Some(true));

        board.apply(&tx, Disconnect { port }).await.unwrap();
        assert!(TcpListener::bind(addr).await.is_err());
        let mut unplugged = TcpStream::connect(addr).await.unwrap();
        assert_eq!(unplugged.read(&mut [0]).await.unwrap(), 0);
        old.shutdown().await.unwrap();
        assert_eq!(a.read(&mut [0]).await.unwrap(), 0);
        exchange(&mut a, &mut old, b"reply").await;
        exchange(&mut b, &mut new, b"live").await;
        let state = board.handle(&tx, None).await.unwrap();
        assert_eq!(state.outlets[0].bytes_down, 9);
        assert_eq!(state.outlets[0].previous, 2);

        board.apply(&tx, Release { port }).await.unwrap();
        assert_eq!(new.read(&mut [0]).await.unwrap(), 0);
        assert!(TcpListener::bind(addr).await.is_ok());
    }).await.unwrap();
}

#[tokio::test]
async fn excludes_all_web_ports_from_both_endpoints_and_preserves_valid_routes() {
    let dir = tempfile::tempdir().unwrap();
    let (mut board, tx) = load(&dir, TrustedPorts::parse("12480-12482,8888").unwrap()).await;
    for port in [12480, 12481, 12482, 8888] {
        let action = Reserve { port: Some(port), target: None };
        assert_eq!(board.apply(&tx, action).await.unwrap_err(), UNAVAILABLE);
        for fixed in [None, Some(12485)] {
            let action = Reserve { port: fixed, target: Some(port) };
            assert_eq!(board.apply(&tx, action).await.unwrap_err(), UNAVAILABLE);
        }
    }
    assert_eq!(board.revision, 0);
    assert!(ResourceManager::new(dir.path().into()).config.switchboard.is_none());
    for target in [None, Some(8889), Some(8889)] {
        board.apply(&tx, Reserve { port: None, target }).await.unwrap();
    }
    let port = board.outlets[0].port;
    assert!(port >= 12483);
    let saved = tokio::fs::read(dir.path().join("agent_state.json")).await.unwrap();
    for blocked in [12480, 12481, 12482, 8888] {
        assert_eq!(board.apply(&tx, Connect { port, target: blocked }).await.unwrap_err(), UNAVAILABLE);
        assert_eq!(board.apply(&tx, Rebind { port, new_port: blocked }).await.unwrap_err(), UNAVAILABLE);
    }
    assert_eq!(tokio::fs::read(dir.path().join("agent_state.json")).await.unwrap(), saved);
    assert_eq!(board.outlets[0].wire().target, None);
    board.apply(&tx, Reserve { port: None, target: None }).await.unwrap();
    for target in [0, port, board.outlets[1].port] {
        assert!(board.apply(&tx, Connect { port, target }).await.is_err());
    }
    board.apply(&tx, Connect { port, target: 5432 }).await.unwrap();
    assert_eq!(board.outlets[0].wire().target, Some(5432));
    assert_eq!(board.revision, 5);
    let update = SwitchboardUpdate { revision: 4, action: Release { port } };
    assert!(board.handle(&tx, Some(update)).await.is_err());
    assert_eq!(board.outlets.len(), 4);

    let other = tempfile::tempdir().unwrap();
    let policy = TrustedPorts::parse("1024-65535").unwrap();
    let (mut restricted, tx) = load(&other, policy).await;
    assert_eq!(restricted.apply(&tx, Reserve { port: None, target: None }).await.unwrap_err(), NO_FREE_PORT);
    assert_eq!(restricted.apply(&tx, Reserve { port: Some(8080), target: None }).await.unwrap_err(), UNAVAILABLE);
}

#[tokio::test]
async fn restart_quarantines_web_endpoints_without_dialing_or_losing_saved_routes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent_state.json");
    let service = local().await;
    let web = local().await;
    let target = service.local_addr().unwrap().port();
    let web_target = web.local_addr().unwrap().port();
    let (mut original, tx) = load(&dir, TrustedPorts::default()).await;
    for destination in [web_target, target, target, web_target] {
        let fixed = local().await.local_addr().unwrap().port();
        original.apply(&tx, Reserve { port: Some(fixed), target: Some(destination) }).await.unwrap();
    }
    let blocked = original.outlets[0].port;
    let web_outlet = original.outlets[1].port;
    let healthy = original.outlets[2].port;
    let both = original.outlets[3].port;
    let bytes = tokio::fs::read(&path).await.unwrap();
    drop(original);
    tokio::task::yield_now().await;

    let policy = TrustedPorts::parse(&format!("{web_target},{web_outlet},{both}")).unwrap();
    let (mut board, tx) = load(&dir, policy).await;
    board.restore().await;
    let state = board.handle(&tx, None).await.unwrap();
    assert_eq!(state.outlets[0].listen_error.as_deref(), Some(UNAVAILABLE));
    assert_eq!(state.outlets[1].listen_error.as_deref(), Some(UNAVAILABLE));
    assert!(state.outlets[2].listen_error.is_none());
    for port in [blocked, web_outlet, both] {
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.is_ok());
        assert!(board.apply(&tx, Check { port }).await.is_err());
    }
    let _web_guard = TcpListener::bind((Ipv4Addr::LOCALHOST, web_outlet)).await.unwrap();
    let _both_guard = TcpListener::bind((Ipv4Addr::LOCALHOST, both)).await.unwrap();
    assert!(board.apply(&tx, Connect { port: web_outlet, target }).await.is_err());
    assert!(board.apply(&tx, Connect { port: healthy, target: web_target }).await.is_err());
    assert!(board.apply(&tx, Rebind { port: blocked, new_port: 12475 }).await.is_err());
    assert!(timeout(Duration::from_millis(50), web.accept()).await.is_err());
    assert!(timeout(Duration::from_millis(50), service.accept()).await.is_err());
    assert_eq!(tokio::fs::read(&path).await.unwrap(), bytes);
    assert_eq!(board.revision, 4);

    // Repair via the same operations exposed by the UI, including a route
    // where both the fixed port and the target are now reserved for Web.
    board.apply(&tx, Disconnect { port: blocked }).await.unwrap();
    assert!(board.outlets[0].error.is_none());
    board.apply(&tx, Connect { port: blocked, target }).await.unwrap();
    let replacement = local().await.local_addr().unwrap().port();
    board.apply(&tx, Rebind { port: web_outlet, new_port: replacement }).await.unwrap();
    board.apply(&tx, Disconnect { port: both }).await.unwrap();
    assert!(board.outlets[3].listener.is_none());
    board.apply(&tx, Release { port: both }).await.unwrap();
    for port in [healthy, blocked, replacement] {
        timeout(Duration::from_secs(3), async {
            let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
            let (mut peer, _) = service.accept().await.unwrap();
            exchange(&mut client, &mut peer, b"ok").await;
        }).await.unwrap();
    }
}

#[tokio::test]
async fn failed_edits_are_atomic_and_restart_rechecks_policy_and_retries_same_address() {
    let dir = tempfile::tempdir().unwrap();
    let busy = local().await;
    let busy_port = busy.local_addr().unwrap().port();
    let (mut board, tx) = load(&dir, TrustedPorts::default()).await;
    // Avoid contending with concurrent tests doing automatic reservations
    // while this test deliberately drops and rebinds the same address.
    let port = local().await.local_addr().unwrap().port();
    board.apply(&tx, Reserve { port: Some(port), target: Some(8080) }).await.unwrap();
    assert_eq!(board.apply(&tx, Reserve { port: Some(busy_port), target: None }).await.unwrap_err(), UNAVAILABLE);
    for candidate in [0, port, 8080, busy_port] {
        assert!(board.apply(&tx, Reserve { port: Some(candidate), target: None }).await.is_err());
    }
    let state = dir.path().join("agent_state.json");
    let prior = dir.path().join("prior");
    std::fs::rename(&state, &prior).unwrap();
    std::fs::create_dir(&state).unwrap();
    assert_eq!(board.apply(&tx, Connect { port, target: 9000 }).await.unwrap_err(), "Cannot save Agent state.");
    std::fs::remove_dir(&state).unwrap();
    std::fs::rename(&prior, &state).unwrap();
    assert_eq!(board.outlets[0].wire().target, Some(8080));
    assert_eq!(board.revision, 1);
    drop(board);
    tokio::task::yield_now().await;
    let (blocked, _) = load(&dir, TrustedPorts::parse(&port.to_string()).unwrap()).await;
    assert_eq!(blocked.outlets[0].error.as_ref().unwrap(), UNAVAILABLE);
    assert!(blocked.outlets[0].listener.is_none());
    drop(blocked);
    let conflict = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    let (mut restored, tx) = load(&dir, TrustedPorts::default()).await;
    assert!(restored.outlets[0].error.is_some());
    drop(conflict);
    restored.restore().await;
    let status = restored.handle(&tx, None).await.unwrap();
    assert_eq!(status.revision, 1);
    assert!(status.outlets[0].listen_error.is_none());
    assert_eq!(status.outlets[0].port, port);
    assert_eq!(status.outlets[0].target, Some(8080));
}

#[tokio::test]
async fn checking_and_failed_dials_do_not_disturb_other_routes() {
    let dir = tempfile::tempdir().unwrap();
    let (mut board, tx) = load(&dir, TrustedPorts::default()).await;
    let service = local().await;
    let target = service.local_addr().unwrap().port();
    board.apply(&tx, Reserve { port: None, target: Some(target) }).await.unwrap();
    let port = board.outlets[0].port;
    board.apply(&tx, Check { port }).await.unwrap();
    assert_eq!(board.handle(&tx, None).await.unwrap().outlets[0].reachable, Some(true));
    drop(service);
    let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    assert_eq!(timeout(Duration::from_secs(4), client.read(&mut [0])).await.unwrap().unwrap(), 0);
    let status = board.handle(&tx, None).await.unwrap();
    assert_eq!(status.revision, 1);
    assert_eq!(status.outlets[0].reachable, Some(false));
    assert_eq!(status.outlets[0].failed, 1);
}

#[tokio::test]
async fn edit_fixed_port_preserves_sessions_and_rolls_back_failed_changes() {
    timeout(Duration::from_secs(6), async {
        let dir = tempfile::tempdir().unwrap();
        let trusted = TrustedPorts::parse("12460-12469").unwrap();
        let (mut board, tx) = load(&dir, trusted.clone()).await;
        let service = local().await;
        let target = service.local_addr().unwrap().port();
        let busy = local().await;
        for _ in 0..4 {
            board.apply(&tx, Reserve { port: None, target: Some(target) }).await.unwrap();
        }
        // Other tests auto-pick the first free outlet. Use a separate
        // ephemeral port for the address we expect to become unreachable.
        let port = local().await.local_addr().unwrap().port();
        board.apply(&tx, Reserve { port: Some(port), target: Some(target) }).await.unwrap();
        let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
        let (mut old, _) = service.accept().await.unwrap();
        for new_port in [0, 12465, target, board.outlets[0].port, busy.local_addr().unwrap().port()] {
            assert!(board.apply(&tx, Rebind { port, new_port }).await.is_err());
        }
        let new_port = local().await.local_addr().unwrap().port();
        let state = dir.path().join("agent_state.json");
        let prior = dir.path().join("prior");
        std::fs::rename(&state, &prior).unwrap();
        std::fs::create_dir(&state).unwrap();
        assert!(board.apply(&tx, Rebind { port, new_port }).await.is_err());
        std::fs::remove_dir(&state).unwrap();
        std::fs::rename(&prior, &state).unwrap();
        assert_eq!(board.revision, 5);
        assert_eq!(board.outlets[4].port, port);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.is_err());
        exchange(&mut client, &mut old, b"still here").await;

        board.apply(&tx, Rebind { port, new_port }).await.unwrap();
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.is_err());
        exchange(&mut old, &mut client, b"still connected").await;
        let mut next = TcpStream::connect((Ipv4Addr::LOCALHOST, new_port)).await.unwrap();
        let (mut new, _) = service.accept().await.unwrap();
        exchange(&mut next, &mut new, b"new").await;
        let state = board.handle(&tx, None).await.unwrap();
        assert_eq!(state.outlets[4].port, new_port);
        assert_eq!(state.outlets[4].active, 2);
        assert_eq!(state.outlets[4].bytes_up, 13);
        drop(board);
        tokio::task::yield_now().await;
        let (reloaded, _) = load(&dir, trusted).await;
        assert_eq!(reloaded.outlets.len(), 5);
        assert_eq!(reloaded.outlets[4].port, new_port);
        assert_eq!(reloaded.outlets[4].wire().target, Some(target));
    }).await.unwrap();
}
