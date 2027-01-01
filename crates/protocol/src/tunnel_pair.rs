//! Optional redundancy below the mux. A ticket is consumed once, by one
//! ordered WebSocket. Both sockets start with LaneReady (consumed by the
//! caller) and carry an identical prefix of the *binary* frame sequence.
//! This includes Open, credit, reset and FIN. WS control frames are local.
//! There is no second loopback dial, HTTP request or application replay.
//!
//! This prefix format is for older peers only. Full queues apply backpressure.
//! New peers negotiate tunnel_resume with explicit counters and repair tickets.
use crate::link::LinkTiming;
use futures_util::{future::BoxFuture, Sink, SinkExt, Stream, StreamExt};
use std::{io, pin::Pin};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use tokio::sync::mpsc;
use tokio::time::timeout;

pub type Dial<S, E> = BoxFuture<'static, Result<S, E>>;
pub type Writer<M> = Pin<Box<dyn Sink<M, Error = io::Error> + Send>>;
pub type Reader<M> = Pin<Box<dyn Stream<Item = io::Result<M>> + Send>>;

// Legacy copies must agree on a contiguous prefix. Cap the extra
// queue even during dial. Each frame is bounded by MUX_MAX_WS_MESSAGE.
const BACKLOG: usize = 64;

pub struct Ready<S, E> {
    first: S,
    first_slot: usize,
    pending: Option<Dial<S, E>>,
    pub degraded: Arc<AtomicBool>,
}

/// Return as soon as either path is usable. Keep dialing the other one
/// concurrently with the first application bytes, even if one dial fails.
pub async fn connect<S, E>(mut primary: Dial<S, E>, mirror: Option<Dial<S, E>>) -> Result<Ready<S, E>, E> {
    let degraded = Arc::new(AtomicBool::new(false));
    let Some(mut mirror) = mirror else {
        return Ok(Ready { first_slot: 0, first: primary.await?, pending: None, degraded });
    };
    let (first, other, slot) = tokio::select! {
        result = &mut primary => (result, mirror, 0),
        result = &mut mirror => (result, primary, 1),
    };
    match first {
        Ok(socket) => Ok(Ready { first_slot: slot, first: socket, pending: Some(other), degraded }),
        Err(_) => {
            degraded.store(true, Ordering::Release);
            Ok(Ready { first_slot: 1 - slot, first: other.await?, pending: None, degraded })
        }
    }
}

#[derive(Clone, Copy)]
pub enum Frame { Binary, Control, Close }

fn closed() -> io::Error { io::Error::new(io::ErrorKind::BrokenPipe, "all mux paths closed") }

async fn fanout<M: Clone>(mut paths: Vec<mpsc::Sender<M>>, msg: M) -> io::Result<Vec<mpsc::Sender<M>>> {
    paths.retain(|tx| !tx.is_closed());
    if paths.len() == 2 {
        // Prefer a copy that can accept the frame now. When both are full,
        // wait for either one. If a path closes during that wait the other
        // still gets the frame, even when its queue is full.
        let (index, sent) = tokio::select! {
            result = paths[0].send(msg.clone()) => (0, result.is_ok()),
            result = paths[1].send(msg.clone()) => (1, result.is_ok()),
        };
        if sent {
            let other = 1 - index;
            if paths[other].send(msg).await.is_err() { paths.swap_remove(other); }
            return Ok(paths);
        }
        paths.swap_remove(index);
    }
    paths.first().ok_or_else(closed)?.send(msg).await.map_err(|_| closed())?;
    Ok(paths)
}

async fn path<S, M, X>(
    socket: S, mut outgoing: mpsc::Receiver<M>, incoming: mpsc::Sender<(Option<u64>, M)>,
    classify: fn(&M) -> Frame, link: LinkTiming,
) where
    S: Sink<M, Error = X> + Stream<Item = Result<M, X>> + Unpin,
{
    let (mut sink, mut source) = socket.split();
    let write = async {
        while let Some(first) = outgoing.recv().await {
            let batch = async {
                sink.feed(first).await?;
                for _ in 1..4 {
                    let Ok(message) = outgoing.try_recv() else { break; };
                    sink.feed(message).await?;
                }
                sink.flush().await
            };
            if !matches!(timeout(link.lane_write(), batch).await, Ok(Ok(()))) { break; }
        }
    };
    let read = async {
        let mut ordinal = 0u64;
        while let Ok(Some(Ok(msg))) = timeout(link.lane_idle(), source.next()).await {
            let id = match classify(&msg) {
                Frame::Binary => {
                    ordinal += 1;
                    Some(ordinal)
                }
                Frame::Control => None,
                Frame::Close => break,
            };
            if incoming.send((id, msg)).await.is_err() { break; }
        }
    };
    tokio::select! { _ = write => {}, _ = read => {} }
}

impl<S: Unpin + Send + 'static, E: Send + 'static> Ready<S, E> {
    pub fn slots(self) -> [Option<Dial<S, E>>; 2] {
        let mut paths: [Option<Dial<S, E>>; 2] = [None, None];
        paths[self.first_slot] = Some(Box::pin(async move { Ok(self.first) }));
        paths[1 - self.first_slot] = self.pending;
        paths
    }

    /// The owner polls the driver alongside the mux reader and writer.
    /// Dropping that owner cancels both paths, including any unfinished dial.
    pub fn split<M, X>(
        self, link: LinkTiming, classify: fn(&M) -> Frame,
    ) -> (Writer<M>, Reader<M>, BoxFuture<'static, ()>)
    where
        S: Sink<M, Error = X> + Stream<Item = Result<M, X>>,
        M: Clone + Send + 'static,
        X: std::error::Error + Send + Sync + 'static,
    {
        let Self { first, pending, degraded, .. } = self;
        let Some(other) = pending else {
            let (sink, source) = first.split();
            return (Box::pin(sink.sink_map_err(io::Error::other)),
                Box::pin(source.map(|v| v.map_err(io::Error::other))),
                Box::pin(std::future::pending()));
        };

        let (a, rx_a) = mpsc::channel(BACKLOG);
        let (b, rx_b) = mpsc::channel(BACKLOG);
        let (tx, rx) = mpsc::channel(16);
        let driver = async move {
            let primary = path(first, rx_a, tx.clone(), classify, link);
            let mirror = async move {
                if let Ok(socket) = other.await {
                    path(socket, rx_b, tx, classify, link).await;
                }
            };
            tokio::pin!(primary, mirror);
            tokio::select! {
                _ = &mut primary => {
                    degraded.store(true, Ordering::Release);
                    mirror.await;
                }
                _ = &mut mirror => {
                    degraded.store(true, Ordering::Release);
                    primary.await;
                }
            }
            // Drain any frames already in the channel before returning EOF.
            std::future::pending::<()>().await;
        };
        let sink = futures_util::sink::unfold(vec![a, b], fanout);
        let source = futures_util::stream::unfold((rx, 0u64), |(mut rx, mut delivered)| async move {
            while let Some((id, msg)) = rx.recv().await {
                if let Some(n) = id {
                    if n <= delivered { continue; }
                    if n != delivered + 1 { return Some((Err(closed()), (rx, delivered))); }
                    delivered = n;
                }
                return Some((Ok(msg), (rx, delivered)));
            }
            None
        });
        (Box::pin(sink), Box::pin(source), Box::pin(driver))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn legacy_full_queue_applies_backpressure_without_losing_either_path() {
        let (a, mut stalled) = mpsc::channel(1);
        let (b, mut live) = mpsc::channel(1);
        let paths = fanout(vec![a, b], 1).await.unwrap();
        assert_eq!(live.recv().await, Some(1));
        let write = tokio::spawn(fanout(paths, 2));
        tokio::task::yield_now().await;
        assert!(!write.is_finished());
        assert_eq!(stalled.recv().await, Some(1));
        assert_eq!(write.await.unwrap().unwrap().len(), 2);
        assert_eq!(stalled.recv().await, Some(2));
        assert_eq!(live.recv().await, Some(2));
    }

    #[tokio::test]
    async fn one_failed_dial_does_not_discard_a_viable_socket() {
        let ready = connect::<u8, ()>(
            Box::pin(async { Err(()) }),
            Some(Box::pin(async { tokio::task::yield_now().await; Ok(5) })),
        ).await.unwrap();
        assert_eq!(ready.first, 5);
        assert!(ready.degraded.load(Ordering::Acquire));
        assert!(connect::<u8, ()>(Box::pin(async { Err(()) }), Some(Box::pin(async { Err(()) }))).await.is_err());
    }

    #[test]
    fn unpaired_mux_open_remains_compatible() {
        let old = r#"{"type":"tunnel_mux_open","ticket":"legacy","compression":true}"#;
        let request: crate::message::HubMessage = serde_json::from_str(old).unwrap();
        assert!(matches!(request, crate::message::HubMessage::TunnelMuxOpen { mirror: None, .. }));
        assert_eq!(serde_json::to_string(&request).unwrap(), old);
    }
}
