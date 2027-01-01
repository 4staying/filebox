use super::*;

/// A dropped/panicking socket task must not leave a detached writer running.
struct WriterTask(tokio::task::JoinHandle<()>);
impl Drop for WriterTask {
    fn drop(&mut self) { self.0.abort(); }
}

struct ConnectionLease {
    context: AgentContext,
    sender: mpsc::Sender<HubMessage>,
    active: bool,
}
impl ConnectionLease {
    async fn release(mut self) {
        cleanup(&self.context, &self.sender).await;
        self.active = false;
    }
}
impl Drop for ConnectionLease {
    fn drop(&mut self) {
        if self.active {
            let context = self.context.clone();
            let sender = self.sender.clone();
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(async move { cleanup(&context, &sender).await; });
            }
        }
    }
}

pub(super) async fn run(
    context: AgentContext, mut sink: AgentSink, mut reader: AgentReader,
    sender: mpsc::Sender<HubMessage>, mut outbound: mpsc::Receiver<HubMessage>, abort: Arc<Notify>,
) {
    let lease = ConnectionLease { context: context.clone(), sender, active: true };
    let Some((timing, activity)) = context.state.inner.read().await.agents.get(&context.agent_id)
        .filter(|a| a.connection_id == context.connection_id)
        .map(|a| (a.control_quality.clone(), a.inbound_activity.clone()))
    else { return; };
    let write_timing = timing.clone();
    let mut writer = WriterTask(tokio::spawn(async move {
        const MAX_WRITE_BATCH: usize = 16;
        let mut batch = Vec::with_capacity(MAX_WRITE_BATCH);
        while let Some(first) = outbound.recv().await {
            batch.clear();
            batch.push(first);
            while batch.len() < MAX_WRITE_BATCH {
                match outbound.try_recv() {
                    Ok(next) => batch.push(next),
                    Err(_) => break,
                }
            }
            if !send_hub_frames_batch(&mut sink, &batch, write_timing.current().control_write()).await {
                tracing::warn!("Agent WS write failed or stalled; closing connection");
                break;
            }
        }
    }));
    let mut last_message = tokio::time::Instant::now();
    loop {
        tokio::select! {
            biased;
            _ = abort.notified() => break,
            _ = &mut writer.0 => break,
            _ = tokio::time::sleep_until(last_message + timing.current().hub_idle()) => {
                tracing::warn!(agent_id = %context.agent_id, "Agent WS receive stalled");
                break;
            }
            frame = reader.next() => {
                let Some(Ok(frame)) = frame else { break; };
                last_message = tokio::time::Instant::now();
                activity.store(true, std::sync::atomic::Ordering::Relaxed);
                match frame {
                    Message::Text(text) => dispatch::dispatch(&context, &text).await,
                    Message::Binary(bytes) => dispatch::dispatch_binary(&context, bytes),
                    Message::Ping(_) => {
                        let mut inner = context.state.inner.write().await;
                        if inner.agents.is_current_connection(&context.agent_id, context.connection_id) {
                            inner.agents.send_ping(&context.agent_id);
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }
    drop(writer);
    lease.release().await;
}

pub(super) async fn cleanup(context: &AgentContext, sender: &mpsc::Sender<HubMessage>) {
    // Mark offline before releasing waiters. New HTTP requests cannot bind to
    // a generation whose transport has stopped. Replacement sockets stay live.
    {
        let mut inner = context.state.inner.write().await;
        let current = inner.agents.is_current_connection(&context.agent_id, context.connection_id);
        if let Some(agent) = inner.agents.get_mut(&context.agent_id).filter(|_| current) {
            let generation = agent.forward_generation;
            if agent.forward_instance.is_some() {
                let deadline = tokio::time::Instant::now() + filebox_protocol::tunnel_resume::CONTROL_GRACE;
                agent.forward_until = Some(deadline);
                let context = context.clone();
                tokio::spawn(async move {
                    tokio::time::sleep_until(deadline).await;
                    let mut inner = context.state.inner.write().await;
                    if let Some(agent) = inner.agents.get_mut(&context.agent_id)
                        .filter(|a| a.connection_id == context.connection_id && a.forward_until == Some(deadline)) {
                        agent.forward_instance = None;
                        context.state.tunnels.disconnect(&context.agent_id, generation);
                    }
                });
            } else {
                context.state.tunnels.disconnect(&context.agent_id, generation);
            }
        }
        inner.agents.unregister(&context.agent_id, sender);
        if current && inner.agents.get(&context.agent_id).is_some_and(|a| a.sender.same_channel(sender)) {
            AppState::emit_sse_locked(&inner, "agent_disconnected", serde_json::json!({
                "agent_id": context.agent_id,
                "name": inner.agents.get(&context.agent_id).map(|a| &a.name),
            })).await;
        }
    }
    context.state.fail_pending_for_connection(&context.agent_id, context.connection_id).await;
}
