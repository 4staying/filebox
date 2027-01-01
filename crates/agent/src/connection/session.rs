use super::*;

#[path = "resources.rs"] mod resources;
#[path = "filesystem.rs"] mod filesystem;
#[path = "control.rs"] mod control;
#[path = "search.rs"] mod search;
#[path = "session_manager.rs"] mod session_manager;
#[path = "office.rs"] mod office;
#[path = "uploads.rs"] mod uploads;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum DisconnectReason {
    ConnectFailed,
    ConnectTimeout,
    AuthSendFailed,
    AuthRejected,
    UnexpectedAuthResponse,
    AuthWaitFailed,
    RegisterFailed,
    WriterStopped,
    ControlQueueClosed,
    InboundTimeout,
    StreamEnded,
    ReadFailed,
    HubClosed,
}

/// Exactly one transport generation. Business handlers can enqueue replies
/// and start bounded work, but never access or wait on the socket writer.
pub(super) struct ConnectionSession<'a> {
    runtime: &'a mut AgentRuntime,
    link: filebox_protocol::tunnel_resume::Quality,
    assigned_agent_id: String,
    writer: ConnectionWriter,
    control_tx: mpsc::Sender<Message>,
    wiring_tx: mpsc::Sender<(resources::WiringRequest, crate::switchboard::WiringChange)>,
    wiring_rx: mpsc::Receiver<(resources::WiringRequest, crate::switchboard::WiringChange)>,
    search_tx: mpsc::Sender<AgentMessage>,
    session_failures: mpsc::Sender<AgentMessage>,
    bandwidth: Arc<SessionBandwidth>,
    office_tx: mpsc::Sender<AgentMessage>,
    stats_tx: mpsc::Sender<AgentMessage>,
    fs_tx: mpsc::Sender<Message>,
    temp_tx: mpsc::Sender<AgentMessage>,
    dir_tx: mpsc::Sender<AgentMessage>,
    fs_admission: Arc<Semaphore>,
    tunnel_admission: Arc<Semaphore>,
    allowed_forward_ports: crate::tunnel_mux::AllowedPorts,
    stats_admission: Arc<Semaphore>,
    dir_list_admission: Arc<Semaphore>,
    fs_cancellations: FsCancellationMap,
    tasks: JoinSet<()>,
    temp_writers: HashMap<String, uploads::UploadWriter>,
    cancelled: bool,
}

impl<'a> ConnectionSession<'a> {
    #[cfg(test)]
    pub(super) fn new<W>(runtime: &'a mut AgentRuntime, write: W, assigned_agent_id: String) -> Self
    where
        W: SinkExt<Message> + Unpin + Send + 'static,
    {
        Self::with_link(runtime, write, assigned_agent_id, LinkTiming::Normal)
    }

    pub(super) fn with_link<W>(runtime: &'a mut AgentRuntime, write: W, assigned_agent_id: String, link: LinkTiming) -> Self
    where
        W: SinkExt<Message> + Unpin + Send + 'static,
    {
        let (search_tx, search_rx) = mpsc::channel(32);
        let (session_failures, failure_rx) = mpsc::channel(2);
        let (office_tx, office_rx) = mpsc::channel(32);
        let (stats_tx, stats_rx) = mpsc::channel(8);
        let (fs_tx, fs_rx) = mpsc::channel(128);
        let (temp_tx, temp_rx) = mpsc::channel(16);
        let (dir_tx, dir_rx) = mpsc::channel(32);
        let (control_tx, control_rx) = mpsc::channel(CONTROL_QUEUE_CAPACITY);
        let (wiring_tx, wiring_rx) = mpsc::channel(1);
        let bandwidth = runtime.forwarding.bandwidth.clone();
        // <FILEBOX_SPECIFIC_CODE>
        // Register foreground load probes with the session resource governor (zero scan work).
        {
            let bw = bandwidth.clone();
            let fs_workers = runtime.fs_workers.clone();
            let search_inflight = runtime.search_inflight.clone();
            runtime.session_mgr_service.set_foreground_probe(std::sync::Arc::new(move || {
                ::session_manager::governor::ForegroundSample {
                    uplink_rate_bps: bw.foreground_bps(),
                    fs_workers_busy: fs_workers.available_permits() == 0,
                    search_inflight: search_inflight.load(std::sync::atomic::Ordering::Relaxed) > 0,
                    reconnecting: false,
                }
            }));
        }
        // </FILEBOX_SPECIFIC_CODE>
        let link = filebox_protocol::tunnel_resume::Quality::new(link);
        let writer = ConnectionWriter(tokio::spawn(run_connection_writer_with_framed(
            write,
            control_rx,
            vec![fs_rx],
            vec![search_rx, office_rx, stats_rx, dir_rx, temp_rx, failure_rx],
            bandwidth.clone(), link.clone(),
        )));
        let allowed_forward_ports = runtime.forwarding.allowed.clone();
        allowed_forward_ports.replace(runtime.resource_mgr.config.forwards.iter().map(|f| f.port).collect());
        let tunnel_admission = runtime.forwarding.admission.clone();
        Self {
            runtime, link, assigned_agent_id, writer, control_tx, search_tx, office_tx, session_failures, bandwidth,
            wiring_tx, wiring_rx,
            stats_tx, fs_tx, temp_tx, dir_tx,
            fs_admission: Arc::new(Semaphore::new(FS_MAX_INFLIGHT)),
            tunnel_admission,
            allowed_forward_ports,
            stats_admission: Arc::new(Semaphore::new(8)),
            dir_list_admission: Arc::new(Semaphore::new(DIR_LIST_MAX_INFLIGHT)),
            fs_cancellations: Arc::new(Mutex::new(HashMap::new())),
            tasks: JoinSet::new(), temp_writers: HashMap::new(), cancelled: false,
        }
    }

    pub(super) async fn drive<R, E>(&mut self, read: &mut R) -> DisconnectReason
    where R: futures_util::Stream<Item = Result<Message, E>> + Unpin,
          E: std::fmt::Display,
    {
        let mut ping_interval = tokio::time::interval(HEARTBEAT_INTERVAL);
        let mut last_message = tokio::time::Instant::now();
        let control_tx = self.control_tx.clone();
        loop {
            // This loop alone produces control frames. Reserve room for BOTH
            // Updated + Applied before accepting any new request; the fair
            // writer only frees capacity. Liveness still runs while paused.
            let control_ready = self.control_tx.capacity() >= CONTROL_REPLY_SLOTS;
            tokio::select! {
                result = &mut self.writer.0 => {
                    if let Err(error) = result { tracing::warn!("Agent WS writer ended: {}", error); }
                    return DisconnectReason::WriterStopped;
                }
                capacity = control_tx.reserve_many(CONTROL_REPLY_SLOTS), if !control_ready => {
                    match capacity {
                        Ok(permits) => drop(permits),
                        Err(_) => return DisconnectReason::ControlQueueClosed,
                    }
                }
                Some(result) = self.tasks.join_next(), if !self.tasks.is_empty() => {
                    if let Err(error) = result { tracing::warn!("Agent worker task ended unexpectedly: {}", error); }
                }
                Some((request, change)) = self.wiring_rx.recv() => {
                    self.runtime.resource_mgr.finish_save().await;
                    self.save_wiring(request, change);
                }
                _ = tokio::time::sleep_until(last_message + self.link.current().agent_idle()) => {
                    tracing::warn!("No message from hub in {}s, reconnecting", self.link.current().agent_idle().as_secs());
                    return DisconnectReason::InboundTimeout;
                }
                message = read.next(), if control_ready => {
                    if matches!(&message, Some(Ok(_))) { last_message = tokio::time::Instant::now(); }
                    match message {
                        None => return DisconnectReason::StreamEnded,
                        Some(Err(error)) => {
                            tracing::info!("Read error: {}", error);
                            return DisconnectReason::ReadFailed;
                        }
                        Some(Ok(Message::Text(text))) => match serde_json::from_str::<HubMessage>(&text) {
                            // Preserve wire order. Only an overlapping mutation
                            // needs to settle an outstanding save first.
                            Ok(message @ (HubMessage::ResourcesSetDesired { .. }
                                | HubMessage::CollectionsSetDesired { .. } | HubMessage::ForwardsSetDesired { .. }))
                                if self.runtime.resource_mgr.has_pending_save() => {
                                let finish = self.runtime.resource_mgr.finish_save();
                                tokio::select! {
                                    _ = finish => {}
                                    _ = &mut self.writer.0 => return DisconnectReason::WriterStopped,
                                    _ = tokio::time::sleep_until(last_message + self.link.current().agent_idle()) =>
                                        return DisconnectReason::InboundTimeout,
                                }
                                if let Err(reason) = self.dispatch(message) { return reason; }
                            }
                            Ok(message) => if let Err(reason) = self.dispatch(message) { return reason; },
                            Err(error) => tracing::debug!("Failed to parse hub message: {}", error),
                        },
                        Some(Ok(Message::Ping(data))) => {
                            if !queue_frame(&self.control_tx, Message::Pong(data)) {
                                return DisconnectReason::ControlQueueClosed;
                            }
                        }
                        Some(Ok(Message::Close(_))) => return DisconnectReason::HubClosed,
                        _ => {}
                    }
                }
                _ = ping_interval.tick(), if control_ready => {
                    self.temp_writers.retain(|_, writer| writer.is_active());
                    if !queue_agent_message(&self.control_tx, &AgentMessage::Heartbeat) {
                        return DisconnectReason::ControlQueueClosed;
                    }
                }
            }
        }
    }

    fn dispatch(&mut self, message: HubMessage) -> Result<(), DisconnectReason> {
        self.temp_writers.retain(|_, writer| writer.is_active());
        match message {
            HubMessage::SwitchboardRequest { req_id, update } => {
                if let (Ok(slot), Ok(reply)) = (self.runtime.switchboard.clone().try_reserve_owned(), self.stats_tx.clone().try_reserve_owned()) {
                    let changes = if update.is_some() { self.wiring_writer(req_id.clone()) }
                        else { mpsc::channel(1).0 };
                    slot.send(crate::switchboard::Request {
                        req_id, update, reply, changes,
                    });
                    return Ok(());
                }
                let response = AgentMessage::SwitchboardResponse {
                    req_id, board: None, error: Some("Switchboard busy. Try again.".into()),
                };
                if queue_agent_message(&self.control_tx, &response) { Ok(()) }
                else { Err(DisconnectReason::ControlQueueClosed) }
            }
            HubMessage::TunnelOpen { ticket, port, compression } => {
                let code = if !self.runtime.port_forward { Some("disabled") }
                    else if !self.runtime.resource_mgr.trusted_ports.allows(port) { Some("port_not_trusted") }
                    else if !self.runtime.resource_mgr.config.forwards.iter().any(|f| f.port == port) { Some("not_allowed") }
                    else { None };
                if let Some(code) = code {
                    if !queue_agent_message(&self.control_tx, &AgentMessage::TunnelFailed { ticket, code: code.into() }) {
                        return Err(DisconnectReason::ControlQueueClosed);
                    }
                } else {
                    let admission = self.tunnel_admission.clone();
                    let bandwidth = self.bandwidth.clone();
                    let url = build_ws_url(&self.runtime.hub_url).replace("/ws/agent", "/ws/agent-data");
                    let agent = self.runtime.stable_agent_id.clone();
                    let tx = self.control_tx.clone();
                    self.tasks.spawn(async move {
                        let Ok(Ok(_permit)) = tokio::time::timeout(Duration::from_secs(30), admission.acquire_owned()).await else {
                            let _ = queue_agent_message(&tx, &AgentMessage::TunnelFailed { ticket, code: "busy".into() });
                            return;
                        };
                        if let Err(error) = crate::tunnel::run(
                            url, agent, ticket.clone(), port, compression, |n| bandwidth.foreground(n),
                        ).await {
                            tracing::debug!(%error, "Forward tunnel ended");
                            let response = AgentMessage::TunnelFailed { ticket, code: "refused".into() };
                            let _ = tx.send(Message::Text(serde_json::to_string(&response).unwrap().into())).await;
                        }
                    });
                }
                Ok(())
            }
            HubMessage::TunnelProbe { measured_ms } => {
                self.link.observe(Duration::from_millis(measured_ms));
                self.handle_control(HubMessage::Ping)
            }
            HubMessage::TunnelLease { epoch } if self.runtime.port_forward => {
                self.runtime.forwarding.bind(epoch);
                Ok(())
            }
            HubMessage::TunnelQuic { epoch, lane, offer } => {
                if self.runtime.port_forward {
                    self.runtime.forwarding.offer_quic(epoch, lane, offer);
                }
                Ok(())
            }
            HubMessage::TunnelRepair { epoch, lane, slot, ticket } => {
                let result = if self.runtime.port_forward {
                    self.runtime.forwarding.repair(epoch, lane, slot, ticket.clone())
                } else { Err("disabled") };
                let Err(code) = result else { return Ok(()); };
                if !queue_agent_message(&self.control_tx, &AgentMessage::TunnelFailed { ticket, code: code.into() }) {
                    return Err(DisconnectReason::ControlQueueClosed);
                }
                Ok(())
            }
            HubMessage::TunnelStart { epoch, lane, ticket, mirror } => {
                let policy = crate::tunnel_mux::ForwardPolicy {
                    enabled: self.runtime.port_forward,
                    trusted_ports: self.runtime.resource_mgr.trusted_ports.clone(),
                    allowed_ports: self.allowed_forward_ports.clone(),
                };
                let url = build_ws_url(&self.runtime.hub_url).replace("/ws/agent", "/ws/agent-data");
                if self.runtime.port_forward && self.runtime.forwarding.start(epoch, lane, url,
                    self.runtime.stable_agent_id.clone(), ticket.clone(), mirror.clone(), policy, self.link.current()) {
                    return Ok(());
                }
                for ticket in std::iter::once(ticket).chain(mirror) {
                    if !queue_agent_message(&self.control_tx, &AgentMessage::TunnelFailed { ticket, code: "refused".into() }) {
                        return Err(DisconnectReason::ControlQueueClosed);
                    }
                }
                Ok(())
            }
            HubMessage::TunnelMuxOpen { ticket, compression, mirror } => {
                if !self.runtime.port_forward {
                    if !queue_agent_message(&self.control_tx, &AgentMessage::TunnelFailed { ticket, code: "disabled".into() }) {
                        return Err(DisconnectReason::ControlQueueClosed);
                    }
                } else {
                    let link = self.link.current();
                    let policy = crate::tunnel_mux::ForwardPolicy {
                        enabled: self.runtime.port_forward,
                        trusted_ports: self.runtime.resource_mgr.trusted_ports.clone(),
                        allowed_ports: self.allowed_forward_ports.clone(),
                    };
                    let admission = self.tunnel_admission.clone();
                    let bandwidth = self.bandwidth.clone();
                    let url = build_ws_url(&self.runtime.hub_url).replace("/ws/agent", "/ws/agent-data");
                    let agent = self.runtime.stable_agent_id.clone();
                    let tx = self.control_tx.clone();
                    self.tasks.spawn(async move {
                        if let Err(error) = crate::tunnel_mux::run_lane(url, agent, ticket.clone(), mirror.clone(), compression, policy, admission, bandwidth, link, None).await {
                            tracing::debug!(%error, "Multiplexed forward tunnel lane ended");
                            if let Some(ticket) = mirror {
                                let failure = AgentMessage::TunnelFailed { ticket, code: "refused".into() };
                                let _ = tx.send(Message::Text(serde_json::to_string(&failure).unwrap().into())).await;
                            }
                            let response = AgentMessage::TunnelFailed { ticket, code: "refused".into() };
                            let _ = tx.send(Message::Text(serde_json::to_string(&response).unwrap().into())).await;
                        }
                    });
                }
                Ok(())
            }
            HubMessage::ForwardsSetDesired { req_id, desired_revision, forwards } => {
                let untrusted = self.runtime.resource_mgr.new_untrusted_forward_port(&forwards).is_some();
                let response = match self.runtime.resource_mgr.apply_forwards_desired(desired_revision, forwards) {
                    Ok(forwards_revision) => {
                        let next_ports: std::collections::HashSet<u16> = self.runtime.resource_mgr.config.forwards.iter().map(|f| f.port).collect();
                        self.allowed_forward_ports.replace(next_ports);
                        AgentMessage::ForwardsApplied {
                            req_id, forwards_revision,
                            forwards: self.runtime.resource_mgr.reported_forwards(),
                        }
                    }
                    Err(message) => AgentMessage::ForwardsRejected { req_id, error: if untrusted { "port_not_trusted" } else { "invalid_forward" }.into(), message },
                };
                if queue_agent_message(&self.control_tx, &response) { Ok(()) }
                else { Err(DisconnectReason::ControlQueueClosed) }
            }
            HubMessage::ResourcesSetDesired { .. } | HubMessage::CollectionsSetDesired { .. } => self.handle_resources(message),
            HubMessage::FsListRequest { .. } | HubMessage::FsStatRequest { .. } | HubMessage::FileReadRequest { .. } => self.handle_filesystem(message),
            HubMessage::WorkspaceSearchRequest { .. } => self.handle_search(message),
            HubMessage::SessionManagerOpen { ticket } => {
                self.open_session_lane(ticket);
                Ok(())
            }
            HubMessage::OfficeConvertRequest { .. } => self.handle_office(message),
            HubMessage::TempUploadBegin { .. } | HubMessage::TempUploadChunk { .. } | HubMessage::TempCleanupRequest { .. } => self.handle_uploads(message),
            HubMessage::Ping | HubMessage::Cancel { .. } | HubMessage::SysStatsRequest { .. } | HubMessage::Error { .. } => self.handle_control(message),
            _ => Ok(()),
        }
    }

    // No filesystem I/O here: upload workers own staging cleanup. This also
    // runs in Drop when the enclosing task is aborted during an await.
    fn cancel_work(&mut self) {
        if self.cancelled { return; }
        self.cancelled = true;
        self.runtime.forwarding.suspend();
        if let Ok(map) = self.fs_cancellations.lock() {
            for cancellation in map.values() { cancellation.cancel(); }
        }
        if let Ok(map) = self.runtime.search_cancels.lock() {
            for flag in map.values() { flag.store(true, Ordering::Relaxed); }
        }
        if let Some(runtime) = &self.runtime.office_runtime { runtime.cancel_all(); }
        self.temp_writers.clear();
        self.tasks.abort_all();
    }

    pub(super) async fn shutdown(&mut self) {
        self.cancel_work();
        if !self.writer.0.is_finished() {
            let _ = self.control_tx.try_send(Message::Close(None));
            let _ = tokio::time::timeout(CLOSE_SEND_TIMEOUT, &mut self.writer.0).await;
        }
        self.writer.0.abort();
    }
}

impl Drop for ConnectionSession<'_> {
    fn drop(&mut self) {
        // <FILEBOX_SPECIFIC_CODE>
        self.runtime.session_mgr_service.set_foreground_probe(std::sync::Arc::new(|| {
            ::session_manager::governor::ForegroundSample {
                reconnecting: true,
                ..Default::default()
            }
        }));
        // </FILEBOX_SPECIFIC_CODE>
        self.cancel_work();
        self.writer.0.abort();
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
