//! Each application writes an independent QUIC unidirectional stream in
//! each direction. No shared send queue, ordered dispatcher or cross-stream
//! receive barrier. A path failure drops all its workers, never the mux.
use super::*;
use crate::forward_quic::MAX_STREAMS;
use tokio::task::JoinSet;

impl<M> Clone for Codec<M> {
    fn clone(&self) -> Self { *self }
}
impl<M> Copy for Codec<M> {}

async fn write_stream(
    conn: Connection, state: Arc<Shared>, id: u32, wake: Arc<Notify>, quality: Quality,
) -> io::Result<()> {
    let mut stream: Option<quinn::SendStream> = None;
    let mut delay = 250;
    loop {
        let frame = state.journal.lock().unwrap().next_quic(id, &wake);
        let frame = match frame {
            Err(_) => return Ok(()),
            Ok(None) => {
                let Some(tx) = stream.as_ref() else { wake.notified().await; continue; };
                tokio::select! {
                    _ = wake.notified() => continue,
                    _ = tx.stopped() => None,
                }
            }
            Ok(frame) => frame,
        };
        let result = timeout(quality.current().lane_write(), async {
            let frame = frame.ok_or(io::ErrorKind::BrokenPipe)?;
            let tx = match &mut stream {
                Some(tx) => tx,
                None => stream.insert(conn.open_uni().await.map_err(io::Error::other)?),
            };
            // Quinn applies priority only between distinct streams. Never
            // reorder bytes within a stream, even when a FIN follows bulk.
            let priority = if frame.len() <= HEADER + crate::tunnel_mux::MUX_INTERACTIVE_THRESHOLD { 1 } else { 0 };
            tx.set_priority(priority).map_err(io::Error::other)?;
            tx.write_all(&(frame.len() as u32).to_be_bytes()).await.map_err(io::Error::other)?;
            tx.write_all(&frame).await.map_err(io::Error::other)
        }).await;
        if matches!(result, Ok(Ok(()))) {
            delay = 250;
            continue;
        }
        if conn.close_reason().is_some() { return Ok(()); }
        // STOP_SENDING or a blocked stream window must not recycle every
        // application's QUIC path. Discard a partial record, then replay
        // only this stream's unconfirmed suffix on a fresh uni stream.
        if let Some(mut tx) = stream.take() { let _ = tx.reset(1u32.into()); }
        if !state.journal.lock().unwrap().rewind_quic(id, &wake) { return Ok(()); }
        tracing::debug!(stream = id, delay_ms = delay, "Repairing forward QUIC stream");
        sleep(Duration::from_millis(delay)).await;
        delay = (delay * 2).min(15000);
    }
}

async fn read_stream<M>(
    mut rx: quinn::RecvStream, state: Arc<Shared>, tx: mpsc::Sender<M>, codec: Codec<M>, quality: Quality,
) -> io::Result<()> {
    let mut stream_id = None;
    loop {
        let mut prefix = [0;4];
        if rx.read(&mut prefix[..1]).await.map_err(io::Error::other)?.is_none() { return Ok(()); }
        // A quiet stream may live indefinitely. Bound a partially sent
        // record so an abandoned prefix cannot pin a receive buffer.
        let frame = timeout(RECOVERY, async {
            rx.read_exact(&mut prefix[1..]).await.map_err(io::Error::other)?;
            let len = u32::from_be_bytes(prefix) as usize;
            if !(HEADER..=MAX_MESSAGE).contains(&len) { return Err(invalid()); }
            let mut frame = vec![0;len];
            rx.read_exact(&mut frame).await.map_err(io::Error::other)?;
            Ok(frame)
        }).await??;
        let (id, ..) = decode(&frame)?;
        if id == 0 || *stream_id.get_or_insert(id) != id { return Err(invalid()); }
        state.receive(&frame, &tx, &codec, &quality).await?;
    }
}

impl<S, M: Send + Sync + 'static> Lane<S, M> {
    async fn serve_quic(&self, conn: Connection) {
        let _online = self.state.attach(QUIC, self.paths.as_ref());
        // A retired writer may still be flushing and its reader may still
        // be awaiting FIN. Apply backpressure independently to each side
        // instead of tearing down QUIC on a transient worker-count spike.
        let mut readers: JoinSet<io::Result<()>> = JoinSet::new();
        let mut writers: JoinSet<io::Result<()>> = JoinSet::new();
        let limit = MAX_STREAMS as usize;
        let mut metrics = tokio::time::interval(Duration::from_secs(60));
        metrics.tick().await;
        loop {
            tokio::select! {
                _ = conn.closed() => break,
                _ = metrics.tick() => {
                    let stats = conn.stats();
                    tracing::debug!(rtt_ms = conn.rtt().as_millis() as u64, lost = stats.path.lost_packets,
                        sent = stats.path.sent_packets, tx_bytes = stats.udp_tx.bytes,
                        rx_bytes = stats.udp_rx.bytes, "Forward QUIC path quality");
                }
                result = readers.join_next(), if !readers.is_empty() => {
                    match result {
                        Some(Ok(Ok(()))) => {}
                        // Dropping a malformed or truncated uni stream
                        // signals STOP_SENDING to its owning writer.
                        Some(Ok(Err(e))) => tracing::debug!(%e, "Forward QUIC stream ended"),
                        _ => break,
                    }
                }
                result = writers.join_next(), if !writers.is_empty() => {
                    if !matches!(result, Some(Ok(Ok(())))) { break; }
                    self.state.writers.notify_one();
                }
                incoming = conn.accept_uni(), if readers.len() < limit => {
                    let Ok(rx) = incoming else { break; };
                    readers.spawn(read_stream(rx, self.state.clone(), self.tx.clone(), self.codec, self.quality.clone()));
                }
                _ = self.state.writers.notified(), if writers.len() < limit => {
                    let ready = self.state.journal.lock().unwrap().writers(limit - writers.len());
                    for (id, wake) in ready {
                        writers.spawn(write_stream(conn.clone(), self.state.clone(), id, wake, self.quality.clone()));
                    }
                }
            }
        }
        conn.close(0u32.into(), b"path closed");
    }

    pub(super) async fn run_quic(&self, dial: Repair<Connection>, first: Dial<Connection, ()>) {
        let mut delay = 1;
        let mut current = first.await.ok();
        if current.is_none() && !self.passive { sleep(Duration::from_secs(1)).await; }
        loop {
            let next = async {
                loop {
                    if let Ok(conn) = dial(QUIC).await { delay = 1; return conn; }
                    if !self.passive {
                        sleep(Duration::from_secs(delay)).await;
                        delay = (delay * 2).min(120);
                    } else {
                        sleep(Duration::from_millis(250)).await;
                    }
                }
            };
            tokio::pin!(next);
            if let Some(conn) = current.take() {
                let connected = Instant::now();
                tracing::info!("Forward QUIC path attached");
                tokio::select! {
                    replacement = &mut next, if self.passive => {
                        current = Some(replacement);
                        continue;
                    }
                    _ = self.serve_quic(conn) => {}
                }
                tracing::info!("Forward QUIC path lost, using WSS");
                if !self.passive {
                    sleep(Duration::from_secs(if connected.elapsed() >= HEARTBEAT { 1 } else { 5 })).await;
                }
            }
            current = Some(next.await);
        }
    }
}
