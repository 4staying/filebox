use super::*;

impl ConnectionSession<'_> {
    pub(super) fn handle_resources(&mut self, message: HubMessage) -> Result<(), DisconnectReason> {
        let resource_mgr = &mut self.runtime.resource_mgr;
        let dir_cache = &self.runtime.dir_cache;
        let content_cache = &self.runtime.content_cache;
        let assigned_agent_id = &self.assigned_agent_id;
        let control_tx = &self.control_tx;
        match message {
            HubMessage::ResourcesSetDesired {
                req_id,
                desired_revision,
                roots,
            } => {
                tracing::info!(
                    "Received resource update: rev={}, {} roots",
                    desired_revision,
                    roots.len()
                );

                let response = match resource_mgr.apply_desired(desired_revision, roots) {
                    Ok(new_rev) => {
                        // Roots may have changed (path/name/enabled/denylist
                        // semantics via root config), so cached listings could
                        // describe the wrong tree. Drop them all — they re-warm
                        // lazily on the next request. Cheaper and safer than
                        // trying to invalidate granularly.
                        dir_cache.clear();
                        // Same for content: a root's path /
                        // enabled / denylist semantics may have
                        // changed, so cached bytes could
                        // describe the wrong tree.
                        content_cache.clear();

                        let update = AgentMessage::ResourcesUpdated {
                            agent_id: assigned_agent_id.clone(),
                            resource_revision: new_rev,
                            roots: resource_mgr.roots().to_vec(),
                        };
                        if !queue_agent_message(control_tx, &update) {
                            tracing::warn!("Failed to send ResourcesUpdated, reconnecting");
                            return Err(DisconnectReason::ControlQueueClosed);
                        }

                        AgentMessage::ResourcesApplied {
                            req_id: req_id.clone(),
                            agent_id: assigned_agent_id.clone(),
                            resource_revision: new_rev,
                        }
                    }
                    Err(err_msg) => {
                        tracing::warn!("Resource update rejected: {}", err_msg);
                        AgentMessage::ResourcesRejected {
                            req_id: req_id.clone(),
                            agent_id: assigned_agent_id.clone(),
                            current_resource_revision: resource_mgr.resource_revision(),
                            error: "invalid_resource".to_string(),
                            message: err_msg,
                        }
                    }
                };

                if !queue_agent_message(control_tx, &response) {
                    tracing::warn!("Failed to send resource response, reconnecting");
                    return Err(DisconnectReason::ControlQueueClosed);
                }
            }
            HubMessage::CollectionsSetDesired {
                req_id,
                desired_revision,
                collections,
            } => {
                tracing::info!(
                    "Received collections update: rev={}, {} collections",
                    desired_revision,
                    collections.len()
                );

                let response = match resource_mgr.apply_collections_desired(
                    desired_revision,
                    collections,
                ) {
                    Ok(new_rev) => {
                        let update = AgentMessage::CollectionsUpdated {
                            agent_id: assigned_agent_id.clone(),
                            collections_revision: new_rev,
                            collections: resource_mgr.collections().to_vec(),
                        };
                        if !queue_agent_message(control_tx, &update) {
                            tracing::warn!("Failed to send CollectionsUpdated, reconnecting");
                            return Err(DisconnectReason::ControlQueueClosed);
                        }

                        AgentMessage::CollectionsApplied {
                            req_id: req_id.clone(),
                            agent_id: assigned_agent_id.clone(),
                            collections_revision: new_rev,
                        }
                    }
                    Err(err_msg) => {
                        tracing::warn!("Collections update rejected: {}", err_msg);
                        AgentMessage::CollectionsRejected {
                            req_id: req_id.clone(),
                            agent_id: assigned_agent_id.clone(),
                            current_collections_revision: resource_mgr
                                .collections_revision(),
                            error: "invalid_collection".to_string(),
                            message: err_msg,
                        }
                    }
                };

                if !queue_agent_message(control_tx, &response) {
                    tracing::warn!("Failed to send collections response, reconnecting");
                    return Err(DisconnectReason::ControlQueueClosed);
                }
            }
            _ => unreachable!("dispatcher selected the wrong handler"),
        }
        Ok(())
    }
}

use crate::switchboard::WiringChange;
use tokio::sync::oneshot;

// Register at dispatch, before an edit can wait behind another socket request.
// Use the same cancellation owner as file jobs, including disconnect cleanup.
pub(super) struct WiringRequest {
    id: String,
    map: FsCancellationMap,
    token: Arc<FsCancellation>,
    deadline: tokio::time::Instant,
}

impl Drop for WiringRequest {
    fn drop(&mut self) {
        remove_fs_cancellation(&self.map, &self.id, &self.token);
    }
}

pub(super) enum WiringWork {
    Prepare(WiringRequest, WiringChange),
    Publish {
        request: WiringRequest,
        change: WiringChange,
        revisions: (u64, u64, u64),
        permit: oneshot::Sender<PublishWiring>,
    },
}

pub(super) struct PublishWiring {
    change: WiringChange,
    saved: oneshot::Sender<serde_json::Value>,
}

// Once issued, rename cannot be cancelled by disconnecting. The worker
// acknowledges the socket owner even while the Hub is down. Drain the
// result before the resource owner processes another state mutation.
pub(in crate::connection) struct WiringCommit(oneshot::Receiver<serde_json::Value>);

impl WiringCommit {
    pub(super) async fn finish(slot: &mut Option<Self>, manager: &mut ResourceManager) {
        let Some(commit) = slot.as_mut() else { return std::future::pending().await; };
        if let Ok(value) = (&mut commit.0).await {
            manager.apply_switchboard(value);
        }
        *slot = None;
    }
}

fn save_error(error: std::io::Error) -> String {
    tracing::error!(%error, "Failed to persist Agent state");
    "Cannot save Agent state.".into()
}

impl ConnectionSession<'_> {
    pub(super) fn wiring_writer(&mut self, id: String) -> mpsc::Sender<WiringChange> {
        let (tx, mut rx) = mpsc::channel(1);
        let token = FsCancellation::new();
        let map = self.fs_cancellations.clone();
        if let Ok(mut entries) = map.lock() {
            if let Some(previous) = entries.insert(id.clone(), token.clone()) {
                previous.cancel();
            }
        }
        // Allow time for the response before the Hub's 30-second deadline.
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        let request = WiringRequest { id, map, token, deadline };
        let session = self.wiring_tx.clone();
        self.tasks.spawn(async move {
            if let Some(change) = rx.recv().await {
                let _ = session.send(WiringWork::Prepare(request, change)).await;
            }
        });
        tx
    }

    pub(super) fn handle_wiring(&mut self, work: WiringWork) {
        let (request, change) = match work {
            WiringWork::Prepare(request, change) => (request, change),
            WiringWork::Publish { request, change, revisions, permit } => {
                if request.token.is_cancelled() || tokio::time::Instant::now() >= request.deadline {
                    let _ = change.done.send(Err("Wiring update cancelled.".into()));
                } else if self.runtime.resource_mgr.state_revisions() != revisions {
                    // Other settings can change while a file is being prepared.
                    // Never publish a snapshot that predates a revocation.
                    let _ = change.done.send(Err("Agent settings changed. Retry the wiring update.".into()));
                } else {
                    let (saved, result) = oneshot::channel();
                    match permit.send(PublishWiring { change, saved }) {
                        Ok(()) => self.runtime.wiring_commit = Some(WiringCommit(result)),
                        Err(job) => { let _ = job.change.done.send(Err("Cannot save Agent state.".into())); }
                    }
                }
                return;
            }
        };
        if request.token.is_cancelled() || tokio::time::Instant::now() >= request.deadline {
            let _ = change.done.send(Err("Wiring update cancelled.".into()));
            return;
        }
        let prepare = self.runtime.resource_mgr.prepare_switchboard(change.value.clone());
        self.stage_wiring(request, change, prepare);
    }

    pub(super) fn stage_wiring(
        &mut self, request: WiringRequest, change: WiringChange,
        prepare: impl FnOnce() -> std::io::Result<crate::config_store::StagedConfig> + Send + 'static,
    ) {
        let workers = self.runtime.wiring_workers.clone();
        let session = self.wiring_tx.clone();
        let revisions = self.runtime.resource_mgr.state_revisions();
        self.tasks.spawn(async move {
            let token = request.token.clone();
            let deadline = request.deadline;
            let (prepared, staged) = oneshot::channel();
            let (permit, decision) = oneshot::channel::<PublishWiring>();
            let stage = async {
                let worker = workers.acquire_owned().await.map_err(|_| "Agent stopping.")?;
                tokio::task::spawn_blocking(move || {
                    // A stuck syscall retains the permit across reconnects.
                    // All file operations, including cleanup, stay off the socket loop.
                    let _worker = worker;
                    if prepared.is_closed() { return; }
                    let file = match prepare() {
                        Ok(file) => file,
                        Err(error) => { let _ = prepared.send(Err(save_error(error))); return; }
                    };
                    if prepared.send(Ok(())).is_err() { return; }
                    let Ok(PublishWiring { change, saved }) = decision.blocking_recv() else { return; };
                    let result = if token.is_cancelled() || tokio::time::Instant::now() >= deadline {
                        Err("Wiring update cancelled.".into())
                    } else {
                        file.publish().map_err(save_error)
                    };
                    if result.is_ok() { let _ = saved.send(change.value); }
                    let _ = change.done.send(result);
                });
                staged.await.map_err(|_| "Cannot save Agent state.")?
            };
            let outcome = tokio::select! {
                biased;
                _ = request.token.notify.notified() => Err("Wiring update cancelled.".into()),
                _ = tokio::time::sleep_until(deadline) => Err("Saving wiring timed out. Try again.".into()),
                result = stage => result,
            };
            if let Err(error) = outcome {
                let _ = change.done.send(Err(error));
                return;
            }
            let _ = session.send(WiringWork::Publish { request, change, revisions, permit }).await;
        });
    }
}
