use super::*;

#[tokio::test]
async fn retained_untrusted_forward_allows_add_and_remove_and_does_not_mask_invalid_forward_errors() {
    use filebox_protocol::forwards::ForwardConfig;
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.resource_mgr.trusted_ports = crate::trusted_ports::TrustedPorts::parse("9000-9010").unwrap();
    let saved = ForwardConfig { port: 3080, name: "saved".into(), keep_prefix: false, trusted: false };
    let trusted = ForwardConfig { port: 9000, name: "trusted".into(), keep_prefix: false, trusted: false };
    runtime.resource_mgr.config.forwards = vec![saved.clone()];
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    session.dispatch(HubMessage::ForwardsSetDesired {
        req_id: "add".into(), desired_revision: 1, forwards: vec![saved.clone(), trusted.clone()],
    }).unwrap();
    match response(&mut replies).await {
        AgentMessage::ForwardsApplied { forwards, .. } => {
            assert_eq!(forwards[0].port, 3080);
            assert!(!forwards[0].trusted);
            assert!(forwards[1].trusted);
        }
        other => panic!("unexpected reply: {other:?}"),
    }
    for (entry, expected) in [
        (ForwardConfig { port: 8888, ..saved.clone() }, "port_not_trusted"),
        (ForwardConfig { name: "".into(), ..saved.clone() }, "invalid_forward"),
    ] {
        let forwards = if expected == "port_not_trusted" { vec![saved.clone(), trusted.clone(), entry] }
            else { vec![entry, trusted.clone()] };
        session.dispatch(HubMessage::ForwardsSetDesired { req_id: "reject".into(), desired_revision: 2, forwards }).unwrap();
        match response(&mut replies).await {
            AgentMessage::ForwardsRejected { error, message, .. } => {
                assert_eq!(error, expected);
                if expected == "port_not_trusted" {
                    assert!(message.contains("8888"));
                    assert!(!message.contains("3080"));
                }
            }
            other => panic!("unexpected reply: {other:?}"),
        }
        assert_eq!(session.runtime.resource_mgr.config.forwards_revision, 1);
        assert_eq!(session.runtime.resource_mgr.config.forwards, vec![saved.clone(), trusted.clone()]);
    }
    session.dispatch(HubMessage::ForwardsSetDesired { req_id: "remove".into(), desired_revision: 2, forwards: vec![trusted] }).unwrap();
    assert!(matches!(response(&mut replies).await, AgentMessage::ForwardsApplied { forwards_revision: 2, forwards, .. } if forwards.len() == 1 && forwards[0].port == 9000));
    session.shutdown().await;
}

#[tokio::test]
async fn forwards_acknowledge_trusted_ports_and_reject_untrusted_updates_without_mutation() {
    use filebox_protocol::forwards::ForwardConfig;
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.resource_mgr.trusted_ports = crate::trusted_ports::TrustedPorts::parse("9001").unwrap();
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let entry = ForwardConfig { port: 9001, name: "app".into(), keep_prefix: false, trusted: false };
    session.dispatch(HubMessage::ForwardsSetDesired { req_id: "trusted".into(), desired_revision: 1, forwards: vec![entry.clone()] }).unwrap();
    match response(&mut replies).await {
        AgentMessage::ForwardsApplied { req_id, forwards_revision, forwards } => {
            assert_eq!(req_id, "trusted");
            assert_eq!(forwards_revision, 1);
            assert!(forwards[0].trusted);
        }
        other => panic!("unexpected reply: {other:?}"),
    }
    session.dispatch(HubMessage::ForwardsSetDesired {
        req_id: "untrusted".into(), desired_revision: 2,
        forwards: vec![entry, ForwardConfig { port: 9002, name: "denied".into(), keep_prefix: false, trusted: true }],
    }).unwrap();
    match response(&mut replies).await {
        AgentMessage::ForwardsRejected { req_id, error, message } => {
            assert_eq!(req_id, "untrusted");
            assert_eq!(error, "port_not_trusted");
            assert!(message.contains("9002") && message.contains("trusted_ports"));
            assert!(!message.contains("9001"));
        }
        other => panic!("unexpected reply: {other:?}"),
    }
    assert_eq!(session.runtime.resource_mgr.config.forwards_revision, 1);
    assert_eq!(session.runtime.resource_mgr.config.forwards.len(), 1);
    session.shutdown().await;
}

#[tokio::test]
async fn untrusted_tunnel_is_refused_even_with_a_persisted_forward_and_a_forged_trust_flag() {
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.resource_mgr.config.forwards = vec![filebox_protocol::forwards::ForwardConfig {
        port: 9001, name: "persisted".into(), keep_prefix: false, trusted: true,
    }];
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    for port in [9001, 9002] {
        session.dispatch(HubMessage::TunnelOpen { ticket: "ticket".into(), port, compression: true }).unwrap();
        match response(&mut replies).await {
            AgentMessage::TunnelFailed { ticket, code } => {
                assert_eq!(ticket, "ticket");
                assert_eq!(code, "port_not_trusted");
            }
            other => panic!("unexpected reply: {other:?}"),
        }
        assert!(session.tasks.is_empty());
    }
    assert_eq!(session.runtime.resource_mgr.config.forwards.len(), 1);
    assert!(!session.runtime.resource_mgr.reported_forwards()[0].trusted);
    session.shutdown().await;
}

fn incoming(messages: Vec<HubMessage>) -> impl futures_util::Stream<Item = Result<Message, std::io::Error>> + Unpin {
    futures_util::stream::iter(messages.into_iter().map(|message| {
        Ok(Message::Text(serde_json::to_string(&message).unwrap().into()))
    }).chain(std::iter::once(Ok(Message::Close(None)))))
}

fn capture() -> (impl SinkExt<Message> + Unpin + Send + 'static, mpsc::Receiver<Message>) {
    let (tx, rx) = mpsc::channel(512);
    let sink = futures_util::sink::unfold(tx, |tx, frame| async move {
        tx.send(frame).await.unwrap();
        Ok::<_, std::io::Error>(tx)
    });
    (Box::pin(sink), rx)
}

async fn response(rx: &mut mpsc::Receiver<Message>) -> AgentMessage {
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
        if let Message::Text(text) = frame { return serde_json::from_str(&text).unwrap(); }
    }
}

#[tokio::test]
async fn collections_burst_keeps_update_before_ack_and_independent_revision() {
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let messages = (1..=40).map(|revision| HubMessage::CollectionsSetDesired {
        req_id: format!("collections-{revision}"), desired_revision: revision, collections: vec![],
    }).collect();
    assert_eq!(session.drive(&mut incoming(messages)).await, DisconnectReason::HubClosed);
    let mut count = 0;
    while count < 80 {
        let revision = count / 2 + 1;
        match response(&mut replies).await {
            AgentMessage::CollectionsUpdated { collections_revision, .. } => {
                assert_eq!(count % 2, 0); assert_eq!(collections_revision, revision);
            }
            AgentMessage::CollectionsApplied { req_id, collections_revision, .. } => {
                assert_eq!(count % 2, 1); assert_eq!(collections_revision, revision);
                assert_eq!(req_id, format!("collections-{revision}"));
            }
            AgentMessage::Heartbeat => continue,
            other => panic!("unexpected reply: {other:?}"),
        }
        count += 1;
    }
    assert_eq!(session.runtime.resource_mgr.resource_revision(), 0);
    session.shutdown().await;
}

#[tokio::test]
async fn aborting_parent_cancels_work_and_closes_all_response_queues() {
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    let search_flag = Arc::new(AtomicBool::new(false));
    runtime.search_cancels.lock().unwrap().insert("search".into(), search_flag.clone());
    let cancellation = FsCancellation::new();
    let cancellation_for_task = cancellation.clone();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let parent = tokio::spawn(async move {
        let mut session = ConnectionSession::new(&mut runtime, futures_util::sink::drain(), "agent".into());
        session.fs_cancellations.lock().unwrap().insert("file".into(), cancellation_for_task);
        let queued = session.stats_admission.clone().acquire_owned().await.unwrap();
        session.tasks.spawn(async move { let _permit = queued; std::future::pending::<()>().await; });
        ready_tx.send((session.search_tx.clone(), session.fs_tx.clone(), session.stats_admission.clone())).unwrap();
        let mut read = futures_util::stream::pending::<Result<Message, std::io::Error>>();
        session.drive(&mut read).await;
    });
    let (search_tx, fs_tx, stats_admission) = ready_rx.await.unwrap();
    parent.abort();
    assert!(parent.await.unwrap_err().is_cancelled());
    assert!(cancellation.is_cancelled());
    assert!(search_flag.load(Ordering::Relaxed));
    tokio::time::timeout(Duration::from_secs(1), async {
        search_tx.closed().await; fs_tx.closed().await;
        while stats_admission.available_permits() < 8 { tokio::task::yield_now().await; }
    }).await.unwrap();
}

// Hold the only blocking thread to reproduce a stalled disk writer without
// relying on a slow filesystem. Drop releases it even if an assertion fails.
struct BlockingGate(Option<std::sync::mpsc::Sender<()>>);
impl Drop for BlockingGate { fn drop(&mut self) { if let Some(tx) = self.0.take() { let _ = tx.send(()); } } }

#[test]
fn upload_congestion_keeps_ping_cancel_and_reconnect_admission_working() {
    let executor = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(1).build().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.upload_workers = Arc::new(Semaphore::new(1));
    let store = Arc::new(crate::temp_store::TempStore::new(crate::temp_store::TempStoreConfig {
        base_dir: temp.path().join("uploads"), upload_folder_name: "scratch".into(),
        max_file_bytes: 1024, max_total_bytes: 1024,
    }).unwrap());
    runtime.temp_store = Some(store.clone());
    executor.block_on(async {
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let _gate = BlockingGate(Some(release_tx));
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let blocker = tokio::task::spawn_blocking(move || { started_tx.send(()).unwrap(); release_rx.recv().unwrap(); });
        started_rx.await.unwrap();
        let (sink, mut replies) = capture();
        let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
        let cancel = FsCancellation::new();
        session.fs_cancellations.lock().unwrap().insert("file".into(), cancel.clone());
        let mut messages = vec![HubMessage::TempUploadBegin { req_id: "slow".into(), name: "slow.txt".into(), total_size: 17 }];
        for offset in 0..17 {
            messages.push(HubMessage::TempUploadChunk { req_id: "slow".into(), offset, data: vec![b'x'], done: false });
        }
        messages.push(HubMessage::Ping);
        messages.push(HubMessage::Cancel { req_id: "file".into() });
        assert_eq!(tokio::time::timeout(Duration::from_secs(1), session.drive(&mut incoming(messages))).await.unwrap(), DisconnectReason::HubClosed);
        assert!(cancel.is_cancelled());
        let mut failures = 0;
        loop {
            match response(&mut replies).await {
                AgentMessage::TempUploadResponse { error, .. } => { failures += 1; assert!(error.unwrap().starts_with("temp_upload_stalled")); }
                AgentMessage::Pong => break,
                AgentMessage::Heartbeat => {}
                other => panic!("unexpected reply: {other:?}"),
            }
        }
        assert_eq!(failures, 1);
        drop(session);
        // The queued native worker still holds its permit across reconnect.
        assert_eq!(runtime.upload_workers.available_permits(), 0);
        let (sink, mut new_replies) = capture();
        let mut replacement = ConnectionSession::new(&mut runtime, sink, "agent".into());
        replacement.dispatch(HubMessage::TempUploadBegin { req_id: "new".into(), name: "new.txt".into(), total_size: 1 }).unwrap();
        match response(&mut new_replies).await {
            AgentMessage::TempUploadResponse { error, .. } => assert!(error.unwrap().starts_with("agent_overloaded")),
            other => panic!("unexpected overload reply: {other:?}"),
        }
        drop(replacement);
        drop(_gate);
        blocker.await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), async {
            while runtime.upload_workers.available_permits() == 0 { tokio::task::yield_now().await; }
        }).await.unwrap();
        assert!(!std::path::Path::new(&store.upload_dir_str()).join("slow.txt").exists());
        // Cancellation neither leaks quota nor poisons future uploads.
        let (sink, mut final_replies) = capture();
        let mut recovered = ConnectionSession::new(&mut runtime, sink, "agent".into());
        recovered.dispatch(HubMessage::TempUploadBegin { req_id: "ok".into(), name: "ok.txt".into(), total_size: 1 }).unwrap();
        recovered.dispatch(HubMessage::TempUploadChunk { req_id: "ok".into(), offset: 0, data: vec![b'y'], done: true }).unwrap();
        match response(&mut final_replies).await {
            AgentMessage::TempUploadResponse { error, size, .. } => { assert!(error.is_none()); assert_eq!(size, Some(1)); }
            other => panic!("unexpected upload reply: {other:?}"),
        }
        assert_eq!(std::fs::read(std::path::Path::new(&store.upload_dir_str()).join("ok.txt")).unwrap(), b"y");
        drop(recovered);
        assert!(replies.recv().await.is_none(), "cancelled worker sent a second terminal reply");
    });
}

#[test]
fn cancel_and_drop_cover_uploads_with_the_final_chunk_already_queued() {
    let executor = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(1).build().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.temp_store = Some(Arc::new(crate::temp_store::TempStore::new(crate::temp_store::TempStoreConfig {
        base_dir: temp.path().join("uploads"), upload_folder_name: "scratch".into(),
        max_file_bytes: 1, max_total_bytes: 2,
    }).unwrap()));
    let store = runtime.temp_store.clone().unwrap();
    executor.block_on(async {
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let gate = BlockingGate(Some(release_tx));
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let blocker = tokio::task::spawn_blocking(move || { started_tx.send(()).unwrap(); release_rx.recv().unwrap(); });
        started_rx.await.unwrap();
        let mut session = ConnectionSession::new(&mut runtime, futures_util::sink::drain(), "agent".into());
        for id in ["cancel", "drop"] {
            session.dispatch(HubMessage::TempUploadBegin { req_id: id.into(), name: format!("{id}.txt"), total_size: 1 }).unwrap();
            session.dispatch(HubMessage::TempUploadChunk { req_id: id.into(), offset: 0, data: vec![b'x'], done: true }).unwrap();
        }
        session.dispatch(HubMessage::Cancel { req_id: "cancel".into() }).unwrap();
        drop(session);
        drop(gate);
        blocker.await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), async {
            while runtime.upload_workers.available_permits() < 4 { tokio::task::yield_now().await; }
        }).await.unwrap();
        for id in ["cancel", "drop"] {
            assert!(!std::path::Path::new(&store.upload_dir_str()).join(format!("{id}.txt")).exists());
        }
    });
}

#[tokio::test]
async fn partial_upload_cancel_and_drop_reap_staging_and_release_reserved_quota() {
    for explicit_cancel in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let mut runtime = AgentRuntime::for_tests(temp.path());
        let base = temp.path().join("uploads");
        let store = Arc::new(crate::temp_store::TempStore::new(crate::temp_store::TempStoreConfig {
            base_dir: base.clone(), upload_folder_name: "scratch".into(),
            max_file_bytes: 1024, max_total_bytes: 1024,
        }).unwrap());
        runtime.temp_store = Some(store.clone());
        let mut session = ConnectionSession::new(&mut runtime, futures_util::sink::drain(), "agent".into());
        session.dispatch(HubMessage::TempUploadBegin { req_id: "partial".into(), name: "partial.txt".into(), total_size: 512 }).unwrap();
        session.dispatch(HubMessage::TempUploadChunk { req_id: "partial".into(), offset: 0, data: vec![b'x'], done: false }).unwrap();
        let staging = base.join(".staging/partial");
        tokio::time::timeout(Duration::from_secs(2), async {
            while std::fs::metadata(&staging).map(|file| file.len()).unwrap_or(0) != 1 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }).await.unwrap();
        if explicit_cancel { session.dispatch(HubMessage::Cancel { req_id: "partial".into() }).unwrap(); }
        drop(session);
        tokio::time::timeout(Duration::from_secs(2), async {
            while runtime.upload_workers.available_permits() < 4 { tokio::task::yield_now().await; }
        }).await.unwrap();
        assert!(!staging.exists());
        assert!(!base.join("scratch/partial.txt").exists());
        let (sink, mut replies) = capture();
        let mut recovered = ConnectionSession::new(&mut runtime, sink, "agent".into());
        // Consumes the entire quota: an unreleased partial reservation fails.
        recovered.dispatch(HubMessage::TempUploadBegin { req_id: "full".into(), name: "full.txt".into(), total_size: 1024 }).unwrap();
        recovered.dispatch(HubMessage::TempUploadChunk { req_id: "full".into(), offset: 0, data: vec![b'y'; 1024], done: true }).unwrap();
        match response(&mut replies).await {
            AgentMessage::TempUploadResponse { error, size, .. } => { assert!(error.is_none()); assert_eq!(size, Some(1024)); }
            other => panic!("unexpected quota recovery reply: {other:?}"),
        }
    }
}

#[tokio::test]
async fn protocol_sized_upload_chunks_and_empty_final_frames_publish_exact_bytes() {
    let cap = filebox_protocol::message::FILE_CHUNK_MAX_BYTES as usize;
    for total in [0, 2 * cap, 2 * cap + 7] {
        let temp = tempfile::tempdir().unwrap();
        let mut runtime = AgentRuntime::for_tests(temp.path());
        let base = temp.path().join("uploads");
        runtime.temp_store = Some(Arc::new(crate::temp_store::TempStore::new(crate::temp_store::TempStoreConfig {
            base_dir: base.clone(), upload_folder_name: "scratch".into(),
            max_file_bytes: 4 * cap as u64, max_total_bytes: 8 * cap as u64,
        }).unwrap()));
        let (sink, mut replies) = capture();
        let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
        let data: Vec<_> = (0..total).map(|offset| (offset % 251) as u8).collect();
        session.dispatch(HubMessage::TempUploadBegin { req_id: "upload".into(), name: "file.bin".into(), total_size: total as u64 }).unwrap();
        let full = total / cap * cap;
        for (index, chunk) in data[..full].chunks(cap).enumerate() {
            session.dispatch(HubMessage::TempUploadChunk {
                req_id: "upload".into(), offset: (index * cap) as u64, data: chunk.to_vec(), done: false,
            }).unwrap();
        }
        session.dispatch(HubMessage::TempUploadChunk {
            req_id: "upload".into(), offset: full as u64, data: data[full..].to_vec(), done: true,
        }).unwrap();
        match response(&mut replies).await {
            AgentMessage::TempUploadResponse { error, size, .. } => { assert!(error.is_none()); assert_eq!(size, Some(total as u64)); }
            other => panic!("unexpected upload reply: {other:?}"),
        }
        assert_eq!(std::fs::read(base.join("scratch/file.bin")).unwrap(), data);
    }
}

// Drive the same dispatch loop that commits validated wiring in production.
async fn wiring_response(session: &mut ConnectionSession<'_>, replies: &mut mpsc::Receiver<Message>) -> AgentMessage {
    let mut read = futures_util::stream::pending::<Result<Message, std::io::Error>>();
    tokio::select! {
        reason = session.drive(&mut read) => panic!("unexpected disconnect: {reason:?}"),
        message = next_reply(replies) => message,
    }
}

// The writer can enqueue a heartbeat before or after the mutation reply.
async fn next_reply(replies: &mut mpsc::Receiver<Message>) -> AgentMessage {
    loop {
        match response(replies).await {
            AgentMessage::Heartbeat => continue,
            message => return message,
        }
    }
}

// Starting a child may briefly retain a copy of a socket that another test
// just dropped. Keep that window out of explicit close-and-rebind checks.
static SOCKET_HANDOFF: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// A wiring edit used to truncate the shared state before reporting a failed
// write. Isolate the real OS file-size limit and signal disposition in a child.
#[cfg(unix)]
#[tokio::test]
async fn switchboard_short_write_keeps_the_last_complete_agent_state() {
    use crate::config_store::PersistedConfig;
    use filebox_protocol::resources::{CollectionConfig, RootConfig};
    use filebox_protocol::forwards::ForwardConfig;
    const CHILD: &str = "FILEBOX_TEST_SHORT_WRITE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let handoff = SOCKET_HANDOFF.lock().await;
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "connection::session::tests::switchboard_short_write_keeps_the_last_complete_agent_state", "--nocapture"])
            .env(CHILD, "1").spawn().unwrap();
        drop(handoff);
        assert!(child.wait().unwrap().success());
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().to_path_buf();
    let mut runtime = AgentRuntime::for_tests(&dir);
    let mgr = &mut runtime.resource_mgr;
    mgr.apply_desired(7, vec![RootConfig {
        name: "docs".into(), path: dir.display().to_string(), enabled: true, pinned_folders: vec!["/pin".into()],
    }]).unwrap();
    mgr.apply_collections_desired(8, vec![CollectionConfig { name: "reports".into(), items: vec![] }]).unwrap();
    mgr.trusted_ports = crate::trusted_ports::TrustedPorts::parse("9000").unwrap();
    mgr.apply_forwards_desired(9, vec![ForwardConfig {
        name: "app".into(), port: 9000, keep_prefix: true, trusted: false,
    }]).unwrap();
    let path = dir.join("agent_state.json");
    let before = std::fs::read(&path).unwrap();
    let id = mgr.agent_id().to_owned();
    runtime.switchboard = crate::switchboard::start(None, mgr.trusted_ports.clone());
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // Only this subprocess sees the limit. The old JSON fits, the edit does not.
    unsafe {
        assert_eq!(libc::getrlimit(libc::RLIMIT_FSIZE, &mut limit), 0);
        libc::signal(libc::SIGXFSZ, libc::SIG_IGN);
        let cap = libc::rlimit { rlim_cur: before.len() as libc::rlim_t + 12, ..limit };
        assert_eq!(libc::setrlimit(libc::RLIMIT_FSIZE, &cap), 0);
    }
    session.dispatch(reserve_request("short")).unwrap();
    let reply = wiring_response(&mut session, &mut replies).await;
    unsafe { assert_eq!(libc::setrlimit(libc::RLIMIT_FSIZE, &limit), 0); }
    assert!(matches!(reply, AgentMessage::SwitchboardResponse { board: None, error: Some(_), .. }));
    assert!(session.runtime.resource_mgr.config.switchboard.is_none());
    assert!(std::fs::read(&path).unwrap() == before, "short write damaged the live state file");
    let restarted = PersistedConfig::load_or_create(&dir);
    assert_eq!(restarted.agent_id, id);
    assert_eq!(restarted.roots[0].pinned_folders, ["/pin"]);
    assert_eq!(restarted.collections[0].name, "reports");
    assert_eq!(restarted.forwards[0].port, 9000);
    assert!(restarted.switchboard.is_none());
    session.dispatch(reserve_request("retry")).unwrap();
    let AgentMessage::SwitchboardResponse { board: Some(board), .. } = wiring_response(&mut session, &mut replies).await
        else { panic!("retry should succeed on the same revision"); };
    assert_eq!(board.revision, 1);
    // The next write can also come from any of the older resource APIs.
    // It must neither truncate the shared state nor confirm a failed edit.
    let before = std::fs::read(&path).unwrap();
    let mut roots = restarted.roots.clone();
    roots[0].pinned_folders.push(format!("/{}", "x".repeat(100)));
    let mut forwards = restarted.forwards.clone();
    forwards[0].name = "y".repeat(100);
    let mut collections = restarted.collections.clone();
    collections.push(CollectionConfig { name: "additional".into(), items: vec![] });
    let edits = [
        HubMessage::ForwardsSetDesired { req_id: "web".into(), desired_revision: 10, forwards },
        HubMessage::ResourcesSetDesired { req_id: "pin".into(), desired_revision: 8, roots },
        HubMessage::CollectionsSetDesired { req_id: "collection".into(), desired_revision: 9, collections },
    ];
    for edit in edits {
        unsafe {
            let cap = libc::rlimit { rlim_cur: before.len() as libc::rlim_t + 12, ..limit };
            assert_eq!(libc::setrlimit(libc::RLIMIT_FSIZE, &cap), 0);
        }
        let mut input = inbound(vec![edit]);
        let reply = tokio::select! {
            reason = session.drive(&mut input) => panic!("unexpected disconnect: {reason:?}"),
            reply = next_reply(&mut replies) => reply,
        };
        unsafe { assert_eq!(libc::setrlimit(libc::RLIMIT_FSIZE, &limit), 0); }
        assert!(matches!(reply, AgentMessage::ForwardsRejected { .. }
            | AgentMessage::ResourcesRejected { .. } | AgentMessage::CollectionsRejected { .. }), "{reply:?}");
        assert!(!serde_json::to_string(&reply).unwrap().contains(&dir.display().to_string()));
        assert!(std::fs::read(&path).unwrap() == before);
        let disk = PersistedConfig::load_or_create(&dir);
        assert_eq!(disk.agent_id, id);
        assert_eq!(disk.roots, restarted.roots);
        assert_eq!(disk.collections, restarted.collections);
        assert_eq!(disk.forwards, restarted.forwards);
        assert!(disk.switchboard.is_some());
        assert_eq!(serde_json::to_vec(&session.runtime.resource_mgr.config).unwrap(), serde_json::to_vec(&disk).unwrap());
    }
    // A legacy installation can expose only the existing inode for writes.
    // Exercise the actual short write, not just an open-time failure.
    let alias = dir.join("alias");
    std::fs::hard_link(&path, &alias).unwrap();
    let mut roots = restarted.roots.clone();
    roots[0].pinned_folders.push(format!("/{}", "z".repeat(100)));
    unsafe {
        let cap = libc::rlimit { rlim_cur: before.len() as libc::rlim_t + 12, ..limit };
        assert_eq!(libc::setrlimit(libc::RLIMIT_FSIZE, &cap), 0);
    }
    let failed = session.runtime.resource_mgr.apply_desired(8, roots);
    unsafe { assert_eq!(libc::setrlimit(libc::RLIMIT_FSIZE, &limit), 0); }
    assert!(failed.is_err());
    assert!(std::fs::read(&alias).unwrap() == before && std::fs::read(&path).unwrap() == before);
    session.runtime.resource_mgr.apply_desired(8, restarted.roots).unwrap();
    assert_eq!(std::fs::read(&alias).unwrap(), std::fs::read(&path).unwrap());
    assert!(PersistedConfig::load_or_create(&dir).switchboard.is_some());
    session.shutdown().await;
}

fn reserve_request(id: &str) -> HubMessage {
    use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardUpdate};
    HubMessage::SwitchboardRequest {
        req_id: id.into(),
        update: Some(SwitchboardUpdate {
            revision: 0, action: SwitchboardAction::Reserve { port: None, target: None },
        }),
    }
}

#[cfg(unix)]
#[tokio::test]
async fn switchboard_stalled_state_path_does_not_block_ping_or_listing() {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::OpenOptionsExt;
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.resource_mgr.apply_desired(1, vec![filebox_protocol::resources::RootConfig {
        name: "reports".into(), path: temp.path().display().to_string(), enabled: true, pinned_folders: vec![],
    }]).unwrap();
    runtime.switchboard = crate::switchboard::start(None, Default::default());
    let path = temp.path().join("agent_state.json");
    std::fs::rename(&path, temp.path().join("prior")).unwrap();
    let fifo = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    // A separate OS thread releases even a synchronous open on the old code.
    let (finish, wait) = std::sync::mpsc::channel();
    let guard = std::thread::spawn(move || {
        if wait.recv_timeout(Duration::from_secs(2)).is_err() {
            let _reader = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path).unwrap();
            let _ = wait.recv_timeout(Duration::from_secs(3));
        }
    });
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    session.dispatch(reserve_request("slow")).unwrap();
    let start = Instant::now();
    let mut read = Box::pin(futures_util::stream::once(async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        Ok::<_, std::io::Error>(Message::Text(serde_json::to_string(&HubMessage::Ping).unwrap().into()))
    }).chain(futures_util::stream::once(async {
        let list = HubMessage::FsListRequest {
            req_id: "list".into(), root: "reports".into(), path: "/".into(), limit: 20, cursor: None, dirs_only: None,
        };
        Ok(Message::Text(serde_json::to_string(&list).unwrap().into()))
    })).chain(futures_util::stream::pending()));
    let mut rejected = false;
    tokio::select! {
        reason = session.drive(&mut read) => panic!("unexpected disconnect: {reason:?}"),
        _ = async {
            let (mut pong, mut list, mut result) = (false, false, false);
            while !(pong && list && result) {
                match next_reply(&mut replies).await {
                    AgentMessage::Pong => pong = true,
                    AgentMessage::FsListResponse { error: None, .. } => list = true,
                    AgentMessage::SwitchboardResponse { error, .. } => {
                        rejected = error.is_some();
                        result = true;
                    }
                    other => panic!("unexpected reply: {other:?}"),
                }
            }
        } => {}
    }
    let elapsed = start.elapsed();
    let _ = finish.send(());
    guard.join().unwrap();
    assert!(elapsed < Duration::from_secs(1), "wiring blocked the session for {elapsed:?}");
    assert!(rejected && session.runtime.resource_mgr.config.switchboard.is_none());
    session.shutdown().await;
}

// Pause the real file job at a precise point. Dropping the test's sender
// also wakes it on failure, so a failed assertion cannot strand Tokio.
async fn pause_save(
    session: &mut ConnectionSession<'_>, request: HubMessage, in_rename: bool,
) -> tokio::sync::oneshot::Sender<()> {
    let (started, waiting) = tokio::sync::oneshot::channel();
    let (release, paused) = tokio::sync::oneshot::channel();
    let pause = Box::new(move || {
        let _ = started.send(());
        let _ = paused.blocking_recv();
    });
    if in_rename { session.runtime.resource_mgr.at_rename = Some(pause); }
    else { session.runtime.resource_mgr.before_replace = Some(pause); }
    session.dispatch(request).unwrap();
    let mut read = futures_util::stream::pending::<Result<Message, std::io::Error>>();
    tokio::select! {
        reason = session.drive(&mut read) => panic!("unexpected disconnect: {reason:?}"),
        result = tokio::time::timeout(Duration::from_secs(5), waiting) => result.unwrap().unwrap(),
    }
    release
}

fn inbound(messages: Vec<HubMessage>) -> impl futures_util::Stream<Item = Result<Message, std::io::Error>> + Unpin {
    futures_util::stream::iter(messages.into_iter().map(|msg| {
        Ok(Message::Text(serde_json::to_string(&msg).unwrap().into()))
    })).chain(futures_util::stream::pending())
}

#[cfg(unix)]
#[tokio::test]
async fn switchboard_rechecks_state_after_sync_before_replacing_it() {
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
    for case in ["read-only", "replacement", "retarget", "hard-link", "in-place"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent_state.json");
        let backing = dir.path().join("previous");
        let mut runtime = AgentRuntime::for_tests(dir.path());
        if case == "retarget" {
            std::fs::rename(&path, &backing).unwrap();
            symlink(&backing, &path).unwrap();
        }
        runtime.switchboard = crate::switchboard::start(None, Default::default());
        let (sink, mut replies) = capture();
        let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
        let release = pause_save(&mut session, reserve_request(case), false).await;
        let original = std::fs::read(&path).unwrap();
        match case {
            "read-only" => std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o400)).unwrap(),
            "hard-link" => std::fs::hard_link(&path, &backing).unwrap(),
            "in-place" => { ResourceManager::new(dir.path().into()).apply_desired(57, vec![]).unwrap(); }
            _ => {
                let other = dir.path().join("other");
                std::fs::create_dir(&other).unwrap();
                ResourceManager::new(other.clone()).apply_desired(57, vec![]).unwrap();
                if case == "replacement" {
                    std::fs::rename(other.join("agent_state.json"), &path).unwrap();
                } else {
                    std::fs::remove_file(&path).unwrap();
                    symlink(other.join("agent_state.json"), &path).unwrap();
                }
            }
        }
        let expected = std::fs::read(&path).unwrap();
        let meta = std::fs::metadata(&path).unwrap();
        release.send(()).unwrap();
        let reply = wiring_response(&mut session, &mut replies).await;
        assert!(matches!(reply, AgentMessage::SwitchboardResponse { error: Some(e), board: None, .. }
            if e == "Cannot save Agent state."), "{case}");
        assert!(std::fs::read(&path).unwrap() == expected, "{case}");
        assert_eq!(std::fs::metadata(&path).unwrap().mode(), meta.mode());
        assert_eq!(std::fs::metadata(&path).unwrap().ino(), meta.ino());
        if case == "retarget" || case == "hard-link" { assert!(std::fs::read(&backing).unwrap() == original); }
        if case == "retarget" { assert!(path.is_symlink()); }
        let restarted = ResourceManager::new(dir.path().into());
        if matches!(case, "retarget" | "replacement" | "in-place") {
            assert_eq!(restarted.resource_revision(), 57);
            // The stale process must also decline a retry against the new file.
            session.dispatch(reserve_request("retry")).unwrap();
            assert!(matches!(wiring_response(&mut session, &mut replies).await,
                AgentMessage::SwitchboardResponse { error: Some(_), board: None, .. }));
            assert!(std::fs::read(&path).unwrap() == expected);
        }
        assert!(restarted.config.switchboard.is_none());
        session.dispatch(HubMessage::SwitchboardRequest { req_id: "read".into(), update: None }).unwrap();
        let AgentMessage::SwitchboardResponse { board: Some(board), .. } = wiring_response(&mut session, &mut replies).await
            else { panic!("failed status query"); };
        assert!(board.outlets.is_empty() && board.revision == 0);
        session.shutdown().await;
    }
}

#[tokio::test]
async fn switchboard_cancellation_and_deadline_discard_staged_files_and_sockets() {
    use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardUpdate};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent_state.json");
    let mut runtime = AgentRuntime::for_tests(dir.path());
    runtime.switchboard = crate::switchboard::start(None, Default::default());
    let before = std::fs::read(&path).unwrap();
    let workers = runtime.wiring_workers.clone();
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let _handoff = SOCKET_HANDOFF.lock().await;
    let mut candidate = (21000..21100).find_map(|p| std::net::TcpListener::bind(("127.0.0.1", p)).ok()).unwrap();
    let port = candidate.local_addr().unwrap().port();
    for id in ["cancel", "deadline"] {
        drop(candidate);
        let request = HubMessage::SwitchboardRequest {
            req_id: id.into(),
            update: Some(SwitchboardUpdate {
                revision: 0, action: SwitchboardAction::Reserve { port: Some(port), target: None },
            }),
        };
        let release = pause_save(&mut session, request, false).await;
        assert!(std::fs::read(&path).unwrap() == before);
        if id == "cancel" {
            session.dispatch(HubMessage::Cancel { req_id: id.into() }).unwrap();
        } else {
            tokio::time::pause();
            tokio::time::advance(Duration::from_secs(31)).await;
            tokio::time::resume();
        }
        let reply = wiring_response(&mut session, &mut replies).await;
        assert!(matches!(reply, AgentMessage::SwitchboardResponse { error: Some(_), board: None, .. }));
        candidate = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        release.send(()).unwrap();
        let _idle = tokio::time::timeout(Duration::from_secs(5), workers.acquire()).await.unwrap().unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert!(std::fs::read(&path).unwrap() == before);
        assert!(session.fs_cancellations.lock().unwrap().is_empty());
    }
    assert!(ResourceManager::new(dir.path().into()).config.switchboard.is_none());
    session.shutdown().await;
}

#[tokio::test]
async fn switchboard_wait_for_storage_times_out_and_cannot_commit_on_recovery() {
    let dir = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(dir.path());
    runtime.switchboard = crate::switchboard::start(None, Default::default());
    let root = dir.path().join("reports");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("file.txt"), b"fixture").unwrap();
    runtime.resource_mgr.apply_desired(1, vec![filebox_protocol::resources::RootConfig {
        name: "docs".into(), path: root.display().to_string(), enabled: true, pinned_folders: vec![],
    }]).unwrap();
    let workers = runtime.wiring_workers.clone();
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let path = dir.path().join("agent_state.json");
    let before = std::fs::read(&path).unwrap();
    let resume = pause_save(&mut session, reserve_request("deadline"), false).await;
    session.dispatch(HubMessage::Ping).unwrap();
    assert!(matches!(wiring_response(&mut session, &mut replies).await, AgentMessage::Pong));
    session.dispatch(HubMessage::FsListRequest {
        req_id: "list".into(), root: "docs".into(), path: "/".into(), limit: 20, cursor: None, dirs_only: None,
    }).unwrap();
    assert!(matches!(wiring_response(&mut session, &mut replies).await,
        AgentMessage::FsListResponse { items, error: None, .. } if items.len() == 1));
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(21)).await;
    tokio::time::resume();
    let reply = wiring_response(&mut session, &mut replies).await;
    assert!(matches!(reply, AgentMessage::SwitchboardResponse { error: Some(e), .. } if e.contains("timed out")));
    assert_eq!(workers.available_permits(), 0);
    resume.send(()).unwrap();
    let _idle = tokio::time::timeout(Duration::from_secs(5), workers.acquire()).await.unwrap().unwrap();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    session.dispatch(HubMessage::SwitchboardRequest { req_id: "read".into(), update: None }).unwrap();
    let AgentMessage::SwitchboardResponse { board: Some(board), .. } = wiring_response(&mut session, &mut replies).await
        else { panic!("read failed"); };
    assert_eq!(board.revision, 0);
    assert!(board.outlets.is_empty() && std::fs::read(&path).unwrap() == before);
    session.shutdown().await;
}

#[tokio::test]
async fn stalled_rename_does_not_stall_other_requests_or_apply_rejected_edits_later() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    std::fs::create_dir(&shared).unwrap();
    std::fs::write(shared.join("file.txt"), b"fixture").unwrap();
    let mut runtime = AgentRuntime::for_tests(dir.path());
    runtime.resource_mgr.apply_desired(1, vec![RootConfig {
        name: "docs".into(), path: shared.display().to_string(), enabled: true, pinned_folders: vec![],
    }]).unwrap();
    runtime.resource_mgr.trusted_ports = crate::trusted_ports::TrustedPorts::parse("33333").unwrap();
    runtime.switchboard = crate::switchboard::start(None, runtime.resource_mgr.trusted_ports.clone());
    let workers = runtime.wiring_workers.clone();
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let release = pause_save(&mut session, reserve_request("wire"), true).await;
    let cancel = FsCancellation::new();
    session.fs_cancellations.lock().unwrap().insert("cancel".into(), cancel.clone());
    let mut messages: Vec<_> = (0..32).map(|n| HubMessage::CollectionsSetDesired {
        req_id: format!("burst-{n}"), desired_revision: n + 1, collections: vec![],
    }).collect();
    messages.extend([
        HubMessage::ForwardsSetDesired { req_id: "web".into(), desired_revision: 1, forwards: vec![
            filebox_protocol::forwards::ForwardConfig { name: "app".into(), port: 33333, keep_prefix: false, trusted: false }
        ] },
        HubMessage::CollectionsSetDesired { req_id: "collection".into(), desired_revision: 1, collections: vec![] },
        HubMessage::ResourcesSetDesired { req_id: "pin".into(), desired_revision: 2, roots: session.runtime.resource_mgr.roots().to_vec() },
        HubMessage::Cancel { req_id: "cancel".into() },
        HubMessage::Ping,
        HubMessage::FsListRequest {
            req_id: "list".into(), root: "docs".into(), path: "/".into(), limit: 10, cursor: None, dirs_only: None,
        },
        HubMessage::FileReadRequest {
            req_id: "read".into(), root: "docs".into(), path: "/file.txt".into(),
            offset: 0, length: None, binary: false,
        },
    ]);
    let mut input = inbound(messages);
    let mut got = std::collections::HashSet::new();
    let mut burst = 0;
    tokio::select! {
        reason = session.drive(&mut input) => panic!("unexpected disconnect: {reason:?}"),
        _ = tokio::time::sleep(Duration::from_secs(2)) => panic!("receive loop stalled: {got:?}"),
        _ = async {
            while got.len() < 6 {
                got.insert(match next_reply(&mut replies).await {
                    AgentMessage::ForwardsRejected { .. } => "web",
                    AgentMessage::CollectionsRejected { req_id, .. } if req_id.starts_with("burst-") => {
                        burst += 1;
                        continue;
                    }
                    AgentMessage::CollectionsRejected { .. } => "collection",
                    AgentMessage::ResourcesRejected { .. } => "pin",
                    AgentMessage::Pong => "pong",
                    AgentMessage::FsListResponse { items, error: None, .. } if items.len() == 1 => "list",
                    AgentMessage::FileChunk { data, error: None, .. } if !data.is_empty() => "read",
                    other => panic!("unexpected response {other:?}"),
                });
            }
        } => {}
    }
    assert_eq!(burst, 32);
    assert!(cancel.is_cancelled());
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(25)).await;
    tokio::time::resume();
    assert!(matches!(wiring_response(&mut session, &mut replies).await,
        AgentMessage::SwitchboardResponse { error: Some(e), .. } if e.contains("still")));
    session.dispatch(HubMessage::SwitchboardRequest { req_id: "pending".into(), update: None }).unwrap();
    assert!(matches!(wiring_response(&mut session, &mut replies).await,
        AgentMessage::SwitchboardResponse { board: None, error: Some(_), .. }));
    release.send(()).unwrap();
    let _idle = tokio::time::timeout(Duration::from_secs(5), workers.acquire()).await.unwrap().unwrap();
    session.dispatch(HubMessage::SwitchboardRequest { req_id: "after".into(), update: None }).unwrap();
    assert!(matches!(wiring_response(&mut session, &mut replies).await,
        AgentMessage::SwitchboardResponse { req_id, board: Some(b), .. } if req_id == "after" && b.revision == 1));
    let saved = ResourceManager::new(dir.path().into()).config;
    assert_eq!((saved.resource_revision, saved.collections_revision, saved.forwards_revision), (1, 0, 0));
    assert!(saved.forwards.is_empty() && saved.switchboard.is_some());
    // A retry must merge the actual outcome and keep the original request order.
    let mut retry = inbound(vec![
        HubMessage::ResourcesSetDesired { req_id: "revoke".into(), desired_revision: 2, roots: vec![] },
        HubMessage::FileReadRequest {
            req_id: "after-revoke".into(), root: "docs".into(), path: "/file.txt".into(),
            offset: 0, length: None, binary: false,
        },
    ]);
    tokio::select! {
        reason = session.drive(&mut retry) => panic!("unexpected disconnect: {reason:?}"),
        _ = async {
            let mut denied = false;
            let mut applied = false;
            while !denied || !applied {
                match next_reply(&mut replies).await {
                    AgentMessage::ResourcesUpdated { .. } => {}
                    AgentMessage::ResourcesApplied { resource_revision: 2, .. } => applied = true,
                    AgentMessage::FileChunk { error: Some(_), data, .. } if data.is_empty() => denied = true,
                    other => panic!("unexpected response {other:?}"),
                }
            }
        } => {}
    }
    let saved = ResourceManager::new(dir.path().into()).config;
    assert!(saved.roots.is_empty() && saved.switchboard.is_some());
    session.shutdown().await;
}

#[tokio::test]
async fn switchboard_revocation_precedes_listing_stat_and_file_reads_even_after_reconnect() {
    use filebox_protocol::resources::RootConfig;
    for (in_rename, reconnect) in [(false, false), (true, false), (true, true), (false, true)] {
        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        std::fs::create_dir(&shared).unwrap();
        std::fs::write(shared.join("fixture.txt"), b"sample").unwrap();
        let mut runtime = AgentRuntime::for_tests(dir.path());
        runtime.resource_mgr.apply_desired(1, vec![RootConfig {
            name: "docs".into(), path: shared.display().to_string(), enabled: true, pinned_folders: vec![],
        }]).unwrap();
        runtime.switchboard = crate::switchboard::start(None, Default::default());
        let workers = runtime.wiring_workers.clone();
        let (sink, mut replies) = capture();
        let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
        let release = pause_save(&mut session, reserve_request("edit"), in_rename).await;
        if reconnect {
            session.shutdown().await;
            drop(session);
            let (sink, receiver) = capture();
            replies = receiver;
            session = ConnectionSession::new(&mut runtime, sink, "agent".into());
        }
        // Reads follow a removal in the same input stream. None may capture
        // the old root, even if its response would arrive after the ACK.
        if in_rename {
            // A slow save or reconnect may take longer than the entire
            // conflict budget before the first conflicting frame arrives.
            tokio::time::pause();
            tokio::time::advance(Duration::from_secs(1)).await;
        }
        let mut input = inbound(vec![
            HubMessage::ResourcesSetDesired { req_id: "remove".into(), desired_revision: 5, roots: vec![] },
            HubMessage::FsListRequest {
                req_id: "list".into(), root: "docs".into(), path: "/".into(), limit: 10, cursor: None, dirs_only: None,
            },
            HubMessage::FsStatRequest { req_id: "stat".into(), root: "docs".into(), path: "/fixture.txt".into() },
            HubMessage::FileReadRequest {
                req_id: "read".into(), root: "docs".into(), path: "/fixture.txt".into(),
                offset: 0, length: None, binary: false,
            },
            HubMessage::CollectionsSetDesired { req_id: "collections".into(), desired_revision: 6, collections: vec![] },
            HubMessage::ForwardsSetDesired { req_id: "web".into(), desired_revision: 7, forwards: vec![] },
            HubMessage::Ping,
        ]);
        {
            let drive = session.drive(&mut input);
            tokio::pin!(drive);
            assert!(futures_util::poll!(&mut drive).is_pending());
            let mut release = Some(release);
            if in_rename {
                tokio::time::advance(Duration::from_millis(5)).await;
                assert!(futures_util::poll!(&mut drive).is_pending());
                tokio::time::resume();
                release.take().unwrap().send(()).unwrap();
            }
            let mut applied = Vec::new();
            let mut checked = 0;
            let mut board_done = reconnect;
            tokio::select! {
                reason = &mut drive => panic!("unexpected disconnect: {reason:?}"),
                _ = async {
                    while checked != 4 || applied.len() != 3 || !board_done {
                        match next_reply(&mut replies).await {
                            AgentMessage::ResourcesUpdated { .. } | AgentMessage::CollectionsUpdated { .. } => {}
                            AgentMessage::ResourcesApplied { resource_revision: 5, .. } => applied.push("roots"),
                            AgentMessage::CollectionsApplied { collections_revision: 6, .. } => applied.push("collections"),
                            AgentMessage::ForwardsApplied { forwards_revision: 7, .. } => applied.push("web"),
                            AgentMessage::Pong => checked += 1,
                            AgentMessage::FsListResponse { items, error: Some(_), .. } if items.is_empty() => checked += 1,
                            AgentMessage::FsStatResponse { stat: None, error: Some(_), .. } => checked += 1,
                            AgentMessage::FileChunk { data, error: Some(_), .. } if data.is_empty() => checked += 1,
                            AgentMessage::SwitchboardResponse { error, .. } => {
                                assert_eq!(error.is_none(), in_rename);
                                board_done = true;
                            }
                            other => panic!("unexpected reply after revocation: {other:?}"),
                        }
                    }
                } => {}
            }
            assert_eq!(applied, ["roots", "collections", "web"]);
            if let Some(release) = release { release.send(()).unwrap(); }
        }
        let _idle = tokio::time::timeout(Duration::from_secs(5), workers.acquire()).await.unwrap().unwrap();
        let restarted = ResourceManager::new(dir.path().into());
        assert!(restarted.roots().is_empty());
        assert_eq!(restarted.resource_revision(), 5);
        assert_eq!(restarted.collections_revision(), 6);
        assert_eq!(restarted.config.forwards_revision, 7);
        assert_eq!(restarted.config.switchboard.is_some(), in_rename);
        session.shutdown().await;
    }
}

#[tokio::test]
async fn switchboard_drops_uncommitted_edits_on_disconnect_and_keeps_resource_updates() {
    use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardUpdate};
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.switchboard = crate::switchboard::start(None, Default::default());
    let (sink, _replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    let request = || HubMessage::SwitchboardRequest {
        req_id: "reserve".into(),
        update: Some(SwitchboardUpdate {
            revision: 0, action: SwitchboardAction::Reserve { port: None, target: None },
        }),
    };
    session.dispatch(request()).unwrap();
    // Stop after the bind, before the resource manager has accepted the edit.
    let pending = tokio::time::timeout(Duration::from_secs(5), session.wiring_rx.recv()).await.unwrap().unwrap();
    session.shutdown().await;
    drop(session);
    drop(pending);
    assert!(runtime.resource_mgr.config.switchboard.is_none());

    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    session.dispatch(request()).unwrap();
    session.runtime.resource_mgr.apply_desired(7, vec![]).unwrap();
    let AgentMessage::SwitchboardResponse { board: Some(board), .. } = wiring_response(&mut session, &mut replies).await
        else { panic!("expected the uncommitted revision to remain available"); };
    assert_eq!(board.revision, 1);
    assert_eq!(board.outlets.len(), 1);
    let mut read = inbound(vec![HubMessage::CollectionsSetDesired {
        req_id: "collections".into(), desired_revision: 9, collections: vec![],
    }]);
    tokio::select! {
        reason = session.drive(&mut read) => panic!("unexpected disconnect: {reason:?}"),
        _ = async {
            assert!(matches!(next_reply(&mut replies).await, AgentMessage::CollectionsUpdated { .. }));
            assert!(matches!(next_reply(&mut replies).await, AgentMessage::CollectionsApplied { .. }));
        } => {}
    }
    let state = crate::config_store::PersistedConfig::load_or_create(&temp.path().to_path_buf());
    assert_eq!((state.resource_revision, state.collections_revision), (7, 9));
    let wiring: serde_json::Value = serde_json::from_str(state.switchboard.unwrap().get()).unwrap();
    assert_eq!(wiring["outlets"][0]["port"], board.outlets[0].port);
    session.shutdown().await;
}

#[tokio::test]
async fn switchboard_ignores_disabled_web_forwarding_and_untrusted_saved_forwards() {
    use crate::config_store::PersistedConfig;
    use filebox_protocol::forwards::ForwardConfig;
    use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardUpdate};
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().to_path_buf();
    let service = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target = service.local_addr().unwrap().port();
    // Never contend with parallel tests obtaining ephemeral ports between
    // saving the historical entry and asking the worker to bind it.
    let _handoff = SOCKET_HANDOFF.lock().await;
    let candidate = (21100..21200).find_map(|p| std::net::TcpListener::bind(("127.0.0.1", p)).ok()).unwrap();
    let port = candidate.local_addr().unwrap().port();
    let saved = [port, target].map(|port| ForwardConfig {
        port, name: format!("Old {port}"), keep_prefix: false, trusted: false,
    });
    let mut state = PersistedConfig::new("existing-agent".into());
    state.forwards_revision = 8;
    state.forwards = saved.to_vec();
    state.save_fallible(&dir).unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.port_forward = false;
    runtime.switchboard = crate::switchboard::start(runtime.resource_mgr.config.switchboard.clone(), Default::default());
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    drop(candidate);
    session.dispatch(HubMessage::SwitchboardRequest {
        req_id: "reserve".into(),
        update: Some(SwitchboardUpdate {
            revision: 0, action: SwitchboardAction::Reserve { port: Some(port), target: Some(target) },
        }),
    }).unwrap();
    let reply = wiring_response(&mut session, &mut replies).await;
    let AgentMessage::SwitchboardResponse { board: Some(board), .. } = reply
        else { panic!("expected independent local outlet, got {reply:?}"); };
    assert_eq!(board.outlets[0].port, port);
    assert_eq!(board.outlets[0].target, Some(target));
    assert!(board.outlets[0].listen_error.is_none());
    assert_eq!(session.runtime.resource_mgr.config.forwards, saved);
    let persisted = PersistedConfig::load_or_create(&dir);
    assert_eq!(persisted.agent_id, "existing-agent");
    assert_eq!(persisted.forwards_revision, 8);
    assert_eq!(persisted.forwards, saved);
    for action in [
        HubMessage::TunnelOpen { ticket: "web".into(), port, compression: false },
        HubMessage::TunnelMuxOpen { ticket: "mux".into(), compression: false, mirror: None },
    ] {
        session.dispatch(action).unwrap();
        assert!(matches!(next_reply(&mut replies).await, AgentMessage::TunnelFailed { code, .. } if code == "disabled"));
    }
    session.shutdown().await;
}

#[tokio::test]
async fn switchboard_survives_reconnect_without_making_outlets_web_forwardable() {
    use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardUpdate};
    let temp = tempfile::tempdir().unwrap();
    let mut runtime = AgentRuntime::for_tests(temp.path());
    runtime.switchboard = crate::switchboard::start(runtime.resource_mgr.config.switchboard.clone(), Default::default());
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    session.dispatch(HubMessage::SwitchboardRequest {
        req_id: "reserve".into(),
        update: Some(SwitchboardUpdate {
            revision: 0, action: SwitchboardAction::Reserve { port: None, target: None },
        }),
    }).unwrap();
    let AgentMessage::SwitchboardResponse { board: Some(board), .. } = wiring_response(&mut session, &mut replies).await
        else { panic!("expected reserved outlet"); };
    let port = board.outlets[0].port;
    session.shutdown().await;
    drop(session);
    assert!(tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await.is_err());
    let (sink, mut replies) = capture();
    let mut session = ConnectionSession::new(&mut runtime, sink, "agent".into());
    session.dispatch(HubMessage::ForwardsSetDesired {
        req_id: "web".into(), desired_revision: 1,
        forwards: vec![filebox_protocol::forwards::ForwardConfig {
            port, name: "outlet".into(), keep_prefix: false, trusted: true,
        }],
    }).unwrap();
    assert!(matches!(next_reply(&mut replies).await, AgentMessage::ForwardsRejected { error, .. } if error == "port_not_trusted"));
    assert!(session.runtime.resource_mgr.config.forwards.is_empty());
    session.dispatch(HubMessage::TunnelOpen { ticket: "test".into(), port, compression: false }).unwrap();
    assert!(matches!(next_reply(&mut replies).await, AgentMessage::TunnelFailed { code, .. } if code == "port_not_trusted"));
    session.dispatch(HubMessage::SwitchboardRequest { req_id: "status".into(), update: None }).unwrap();
    let AgentMessage::SwitchboardResponse { board: Some(board), .. } = wiring_response(&mut session, &mut replies).await
        else { panic!("expected switchboard status"); };
    assert_eq!(board.outlets[0].port, port);
    assert_eq!(board.revision, 1);
    session.shutdown().await;
}
