//! One accept loop per fixed socket. Only a new accept consults the wiring.
use std::sync::{Arc, atomic::{AtomicU64, AtomicU8, Ordering::Relaxed}};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch, Semaphore};
use tokio::task::JoinSet;

use filebox_protocol::switchboard::OutletStatus;

pub(super) struct Target {
    pub port: u16,
    active: AtomicU64,
    last_dial: AtomicU8,
}

impl Target {
    pub fn new(port: u16) -> Arc<Self> {
        Arc::new(Self { port, active: 0.into(), last_dial: 0.into() })
    }

    pub async fn dial(&self) -> Option<TcpStream> {
        let stream = tokio::time::timeout(Duration::from_secs(3), crate::tunnel::dial(self.port))
            .await.ok().and_then(Result::ok);
        self.last_dial.store(if stream.is_some() { 1 } else { 2 }, Relaxed);
        stream
    }
}

#[derive(Default)]
pub(super) struct Counters {
    active: AtomicU64,
    total: AtomicU64,
    failed: AtomicU64,
    up: AtomicU64,
    down: AtomicU64,
}

impl Counters {
    pub fn status(&self, port: u16, target: Option<&Target>, listen_error: Option<String>) -> OutletStatus {
        let active = self.active.load(Relaxed);
        OutletStatus {
            port, target: target.map(|t| t.port), listen_error,
            reachable: match target.map(|t| t.last_dial.load(Relaxed)) {
                Some(1) => Some(true),
                Some(2) => Some(false),
                _ => None,
            },
            active, previous: active.saturating_sub(target.map_or(0, |t| t.active.load(Relaxed))),
            total: self.total.load(Relaxed), failed: self.failed.load(Relaxed),
            bytes_up: self.up.load(Relaxed), bytes_down: self.down.load(Relaxed),
        }
    }
}

pub(super) type Replacement = (TcpListener, oneshot::Sender<()>);

pub(super) async fn serve(
    mut listener: TcpListener, mut replacements: mpsc::Receiver<Replacement>,
    route: watch::Receiver<Option<Arc<Target>>>,
    stats: Arc<Counters>, slots: Arc<Semaphore>,
) {
    let mut sessions = JoinSet::new();
    loop {
        let mut client = tokio::select! {
            // Keep the session set alive. Acknowledge only after dropping
            // the old listening socket, so its port can be reused immediately.
            replacement = replacements.recv() => {
                let Some((socket, applied)) = replacement else { break; };
                listener = socket;
                let _ = applied.send(());
                continue;
            }
            Some(_) = sessions.join_next() => continue,
            result = listener.accept() => match result {
                Ok((client, _)) => client,
                Err(error) => {
                    tracing::warn!(%error, "Switchboard accept failed");
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                }
            },
        };
        let Some(target) = route.borrow().clone() else { continue; };
        stats.total.fetch_add(1, Relaxed);
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            stats.failed.fetch_add(1, Relaxed);
            continue;
        };
        let stats = stats.clone();
        sessions.spawn(async move {
            let _permit = permit;
            let Some(mut service) = target.dial().await else {
                stats.failed.fetch_add(1, Relaxed);
                return;
            };
            stats.active.fetch_add(1, Relaxed);
            target.active.fetch_add(1, Relaxed);
            let _ = client.set_nodelay(true);
            let _ = service.set_nodelay(true);
            let (read_client, write_client) = client.split();
            let (read_service, write_service) = service.split();
            let result = tokio::try_join!(
                pump(read_client, write_service, &stats.up),
                pump(read_service, write_client, &stats.down),
            );
            if result.is_err() { stats.failed.fetch_add(1, Relaxed); }
            target.active.fetch_sub(1, Relaxed);
            stats.active.fetch_sub(1, Relaxed);
        });
    }
}

// Bound memory and propagate backpressure in each direction. EOF half-closes
// only that direction so a client can finish a request and still read a reply.
async fn pump(
    mut reader: tokio::net::tcp::ReadHalf<'_>,
    mut writer: tokio::net::tcp::WriteHalf<'_>,
    counter: &AtomicU64,
) -> std::io::Result<()> {
    let mut buffer = vec![0; 32 * 1024];
    loop {
        let n = reader.read(&mut buffer).await?;
        if n == 0 { return writer.shutdown().await; }
        writer.write_all(&buffer[..n]).await?;
        counter.fetch_add(n as u64, Relaxed);
    }
}
