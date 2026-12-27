use super::*;
use SwitchboardAction::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

async fn local() -> TcpListener {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap()
}

async fn exchange(stream: &mut TcpStream, peer: &mut TcpStream, data: &[u8]) {
    stream.write_all(data).await.unwrap();
    let mut bytes = vec![0; data.len()];
    peer.read_exact(&mut bytes).await.unwrap();
    assert_eq!(bytes, data);
}

#[tokio::test]
async fn rewiring_and_unplugging_preserve_live_sessions_and_reservation() {
    timeout(Duration::from_secs(5), async {
        let dir = tempfile::tempdir().unwrap();
        let mut board = Board::load(dir.path().join("board"), TrustedPorts::default(), &[]).await.unwrap();
        let first = local().await;
        let second = local().await;
        let first_port = first.local_addr().unwrap().port();
        let second_port = second.local_addr().unwrap().port();
        board.apply(Reserve { port: None, target: Some(first_port) }, &[]).await.unwrap();
        let port = board.outlets[0].port;
        let addr = (Ipv4Addr::LOCALHOST, port);
        let mut old = TcpStream::connect(addr).await.unwrap();
        let (mut a, _) = first.accept().await.unwrap();
        board.apply(Connect { port, target: second_port }, &[]).await.unwrap();
        let mut new = TcpStream::connect(addr).await.unwrap();
        let (mut b, _) = second.accept().await.unwrap();
        exchange(&mut old, &mut a, b"old").await;
        exchange(&mut new, &mut b, b"new").await;
        let state = board.handle(None, &[]).await.unwrap();
        let s = &state.outlets[0];
        assert_eq!((s.active, s.previous, s.total, s.bytes_up), (2, 1, 2, 6));
        assert_eq!(s.reachable, Some(true));

        board.apply(Disconnect { port }, &[]).await.unwrap();
        assert!(TcpListener::bind(addr).await.is_err());
        let mut unplugged = TcpStream::connect(addr).await.unwrap();
        assert_eq!(unplugged.read(&mut [0]).await.unwrap(), 0);
        old.shutdown().await.unwrap();
        assert_eq!(a.read(&mut [0]).await.unwrap(), 0);
        exchange(&mut a, &mut old, b"reply").await;
        exchange(&mut b, &mut new, b"live").await;
        let state = board.handle(None, &[]).await.unwrap();
        assert_eq!(state.outlets[0].bytes_down, 9);
        assert_eq!(state.outlets[0].previous, 2);

        board.apply(Release { port }, &[]).await.unwrap();
        assert_eq!(new.read(&mut [0]).await.unwrap(), 0);
        assert!(TcpListener::bind(addr).await.is_ok());
    }).await.unwrap();
}

#[tokio::test]
async fn excludes_the_entire_web_policy_and_saved_forwards_but_allows_any_local_service() {
    let dir = tempfile::tempdir().unwrap();
    let mut board = Board::load(dir.path().join("board"), TrustedPorts::parse("12480-12482,8888").unwrap(), &[]).await.unwrap();
    for port in [12480, 12481, 12482, 8888, 12483] {
        let action = Reserve { port: Some(port), target: None };
        assert!(board.apply(action, &[12483]).await.unwrap_err().contains("Web forwarding"));
    }
    for target in [None, Some(8888), Some(8888)] {
        board.apply(Reserve { port: None, target }, &[12483]).await.unwrap();
    }
    let port = board.outlets[0].port;
    assert!(port >= 12484);
    board.apply(Reserve { port: None, target: None }, &[12483]).await.unwrap();
    for target in [0, port, board.outlets[1].port] {
        assert!(board.apply(Connect { port, target }, &[]).await.is_err());
    }
    board.apply(Connect { port, target: 5432 }, &[]).await.unwrap();
    assert_eq!(board.outlets[0].wire().target, Some(5432));
    assert_eq!(board.revision, 5);
    let update = SwitchboardUpdate { revision: 4, action: Release { port } };
    assert!(board.handle(Some(update), &[]).await.is_err());
    assert_eq!(board.outlets.len(), 4);

    let mut all = Board::load(dir.path().join("all"), TrustedPorts::All, &[]).await.unwrap();
    assert!(all.apply(Reserve { port: None, target: None }, &[]).await.is_err());
    assert!(all.apply(Reserve { port: Some(8080), target: None }, &[]).await.is_err());
}

#[tokio::test]
async fn failed_edits_are_atomic_and_restart_rechecks_policy_and_retries_same_address() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("board");
    let busy = local().await;
    let busy_port = busy.local_addr().unwrap().port();
    let mut board = Board::load(path.clone(), TrustedPorts::default(), &[]).await.unwrap();
    // Avoid contending with concurrent tests doing automatic reservations
    // while this test deliberately drops and rebinds the same address.
    let port = local().await.local_addr().unwrap().port();
    board.apply(Reserve { port: Some(port), target: Some(8080) }, &[]).await.unwrap();
    for candidate in [0, port, 8080, busy_port] {
        assert!(board.apply(Reserve { port: Some(candidate), target: None }, &[]).await.is_err());
    }
    board.path = dir.path().join("missing/board");
    assert!(board.apply(Connect { port, target: 9000 }, &[]).await.is_err());
    assert_eq!(board.outlets[0].wire().target, Some(8080));
    assert_eq!(board.revision, 1);
    drop(board);
    tokio::task::yield_now().await;
    let blocked = Board::load(path.clone(), TrustedPorts::parse(&port.to_string()).unwrap(), &[]).await.unwrap();
    assert!(blocked.outlets[0].error.as_ref().unwrap().contains("Web forwarding"));
    assert!(blocked.outlets[0].listener.is_none());
    drop(blocked);
    let conflict = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    let mut restored = Board::load(path, TrustedPorts::default(), &[]).await.unwrap();
    assert!(restored.outlets[0].error.is_some());
    drop(conflict);
    restored.restore(&[]).await;
    let status = restored.handle(None, &[]).await.unwrap();
    assert_eq!(status.revision, 1);
    assert!(status.outlets[0].listen_error.is_none());
    assert_eq!(status.outlets[0].port, port);
    assert_eq!(status.outlets[0].target, Some(8080));
}

#[tokio::test]
async fn checking_and_failed_dials_do_not_disturb_other_routes() {
    let dir = tempfile::tempdir().unwrap();
    let mut board = Board::load(dir.path().join("board"), TrustedPorts::default(), &[]).await.unwrap();
    let service = local().await;
    let target = service.local_addr().unwrap().port();
    board.apply(Reserve { port: None, target: Some(target) }, &[]).await.unwrap();
    let port = board.outlets[0].port;
    board.apply(Check { port }, &[]).await.unwrap();
    assert_eq!(board.handle(None, &[]).await.unwrap().outlets[0].reachable, Some(true));
    drop(service);
    let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    assert_eq!(timeout(Duration::from_secs(4), client.read(&mut [0])).await.unwrap().unwrap(), 0);
    let status = board.handle(None, &[]).await.unwrap();
    assert_eq!(status.revision, 1);
    assert_eq!(status.outlets[0].reachable, Some(false));
    assert_eq!(status.outlets[0].failed, 1);
}

#[tokio::test]
async fn edit_fixed_port_preserves_sessions_and_rolls_back_failed_changes() {
    timeout(Duration::from_secs(6), async {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board");
        let trusted = TrustedPorts::parse("12460-12469").unwrap();
        let mut board = Board::load(path.clone(), trusted.clone(), &[]).await.unwrap();
        let service = local().await;
        let target = service.local_addr().unwrap().port();
        let busy = local().await;
        for _ in 0..4 {
            board.apply(Reserve { port: None, target: Some(target) }, &[]).await.unwrap();
        }
        // Other tests auto-pick the first free outlet. Use a separate
        // ephemeral port for the address we expect to become unreachable.
        let port = local().await.local_addr().unwrap().port();
        board.apply(Reserve { port: Some(port), target: Some(target) }, &[]).await.unwrap();
        let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
        let (mut old, _) = service.accept().await.unwrap();
        for new_port in [0, 12465, 12470, target, board.outlets[0].port, busy.local_addr().unwrap().port()] {
            assert!(board.apply(Rebind { port, new_port }, &[12470]).await.is_err());
        }
        let new_port = local().await.local_addr().unwrap().port();
        board.path = dir.path().join("missing/board");
        assert!(board.apply(Rebind { port, new_port }, &[]).await.is_err());
        board.path = path.clone();
        assert_eq!(board.revision, 5);
        assert_eq!(board.outlets[4].port, port);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.is_err());
        exchange(&mut client, &mut old, b"still here").await;

        board.apply(Rebind { port, new_port }, &[]).await.unwrap();
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.is_err());
        exchange(&mut old, &mut client, b"still connected").await;
        let mut next = TcpStream::connect((Ipv4Addr::LOCALHOST, new_port)).await.unwrap();
        let (mut new, _) = service.accept().await.unwrap();
        exchange(&mut next, &mut new, b"new").await;
        let state = board.handle(None, &[]).await.unwrap();
        assert_eq!(state.outlets[4].port, new_port);
        assert_eq!(state.outlets[4].active, 2);
        assert_eq!(state.outlets[4].bytes_up, 13);
        drop(board);
        tokio::task::yield_now().await;
        let reloaded = Board::load(path, trusted, &[]).await.unwrap();
        assert_eq!(reloaded.outlets.len(), 5);
        assert_eq!(reloaded.outlets[4].port, new_port);
        assert_eq!(reloaded.outlets[4].wire().target, Some(target));
    }).await.unwrap();
}
