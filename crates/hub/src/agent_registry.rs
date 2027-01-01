use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::{mpsc, Notify};

use filebox_protocol::resources::{
    Capabilities, CollectionConfig, CollectionInfo, DesiredCollections, DesiredResources,
    ResourceRevision, RootConfig, RootInfo, TempRootInfo,
};
use filebox_protocol::message::HubMessage;

pub const AGENT_OUTBOUND_QUEUE_CAPACITY: usize = 256;

pub type AgentSender = mpsc::Sender<HubMessage>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentStatus {
    Online,
    Slow,
    Offline,
}

static NEXT_CONNECTION_ID: AtomicU64 = AtomicU64::new(1);

pub struct AgentConnection {
    pub forwards_revision: u64,
    pub forwards_desired_revision: u64,
    pub forwards: Vec<filebox_protocol::forwards::ForwardConfig>,
    pub pending_forwards: Option<(String, Vec<filebox_protocol::forwards::ForwardConfig>)>,
    pub agent_id: String,
    pub name: String,
    /// Monotonic id assigned at register time. Pending requests store this so
    /// disconnect cleanup only fails waiters owned by the dying connection,
    /// not a newer reconnect for the same agent_id.
    pub connection_id: u64,
    // Independent only for authenticated resume-capable peers. These fields
    // are deliberately excluded from AgentInfoResponse and registration logs.
    pub forward_generation: u64,
    pub forward_instance: Option<uuid::Uuid>,
    pub forward_epoch: uuid::Uuid,
    pub forward_until: Option<tokio::time::Instant>,
    pub sender: AgentSender,
    pub session_pool: Arc<crate::session_proxy::SessionPool>,
    pub link: filebox_protocol::link::LinkTiming,
    pub control_quality: filebox_protocol::tunnel_resume::Quality,
    /// One-shot signal used to tell this connection's read loop to exit
    /// when a newer connection for the same agent_id replaces it. Without
    /// this, the old read loop would block on `ws_stream.next()` for the
    /// OS's TCP timeout (~hours on default Linux) — leaking fds on flaky
    /// networks with frequent reconnects.
    pub abort_notify: Arc<Notify>,
    pub status: AgentStatus,
    pub last_seen: Instant,
    pub last_pong: Option<Instant>,
    // Updated by the current WS reader, including binary file frames. Never
    // reuse this flag across registrations, even on a resumed forward lease.
    pub(crate) inbound_activity: Arc<AtomicBool>,
    // Probe replies travel in order on the same control WebSocket.
    probes: VecDeque<Instant>,
    pub rtt_ms: Option<u64>,
    pub resource_revision: u64,
    pub roots: Vec<RootConfig>,
    /// Synthetic write-scoped temp root advertised at Register time. Never
    /// part of `roots` / the desired set — surfaced to the UI alongside them.
    pub temp_root: Option<TempRootInfo>,
    // The scratch mapping is immutable for one registration. A new process
    // or reconnect must not accept commands issued for the old destination.
    pub(crate) registration_id: uuid::Uuid,
    pub collections_revision: u64,
    pub collections: Vec<CollectionConfig>,
    pub capabilities: Capabilities,
    pub pending_update: Option<DesiredResources>,
    /// Request which is currently applying this coalesced state, if any.
    pub(crate) pending_resource_request: Option<String>,
    pub pending_collections_update: Option<DesiredCollections>,
    pub(crate) pending_collection_request: Option<String>,
    pub inflight_requests: u32,
    pub connected_at: u64,
    pub last_config_error: Option<String>,
    pub(crate) config_error_from_forwards: bool,
}

impl AgentConnection {
    pub fn visible_temp_root_name(&self) -> Option<&str> {
        let temp_root = self.temp_root.as_ref()?;
        (!self.roots.iter().any(|root| root.name == temp_root.name))
            .then_some(temp_root.name.as_str())
    }

    pub fn temp_target_id(&self) -> Option<uuid::Uuid> {
        self.visible_temp_root_name().filter(|_| self.capabilities.temp_upload)
            .map(|_| self.registration_id)
    }

    pub fn to_info(&self) -> AgentInfoResponse {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();

        // The synthetic temp root is only usable (and only shown) when no
        // user root shadows its name — user roots take precedence everywhere.
        let temp_visible = self.visible_temp_root_name().is_some();

        AgentInfoResponse {
            forwards_revision: self.forwards_revision,
            forwards: self.pending_forwards.as_ref().map(|(_, f)| f).unwrap_or(&self.forwards).clone(),
            pending_forwards_update: self.pending_forwards.is_some(),
            id: self.agent_id.clone(),
            registration_id: self.registration_id,
            name: self.name.clone(),
            status: match self.status {
                AgentStatus::Online => "online".to_string(),
                AgentStatus::Slow => "slow".to_string(),
                AgentStatus::Offline => "offline".to_string(),
            },
            last_seen: now.saturating_sub(self.last_seen.elapsed().as_secs()),
            rtt_ms: self.rtt_ms,
            inflight: self.inflight_requests,
            resource_revision: self.resource_revision,
            pending_resource_update: self.pending_update.is_some(),
            last_config_error: self.last_config_error.clone(),
            roots: self.roots_info(),
            temp_target_id: self.temp_target_id(),
            temp_root_name: temp_visible
                .then(|| self.temp_root.as_ref().map(|t| t.name.clone()))
                .flatten(),
            // The effective per-file cap the hub actually enforces: the
            // agent's advertised limit floored by the hub's body cap, so the
            // Transfer view advertises what will really be accepted.
            temp_max_file_bytes: temp_visible
                .then(|| {
                    self.temp_root.as_ref().map(|t| {
                        t.max_file_bytes
                            .min(crate::temp_proxy::TEMP_UPLOAD_MAX_BODY_BYTES as u64)
                    })
                })
                .flatten(),
            // Canonical absolute path of the temp folder on the agent — the
            // Transfer view copies it per file so the user can hand a CLI
            // agent on that machine a path to read.
            temp_root_path: temp_visible
                .then(|| self.temp_root.as_ref().map(|t| t.path.clone()))
                .flatten(),
            collections_revision: self.collections_revision,
            pending_collections_update: self.pending_collections_update.is_some(),
            collections: {
                let source = self
                    .pending_collections_update
                    .as_ref()
                    .map(|p| &p.collections)
                    .unwrap_or(&self.collections);
                source
                    .iter()
                    .map(|c| CollectionInfo {
                        name: c.name.clone(),
                        items: c.items.clone(),
                    })
                    .collect()
            },
            capabilities: AgentCapabilitiesInfo {
                port_forward: self.capabilities.port_forward,
                switchboard: self.capabilities.switchboard,
                office_pdf_preview: self.capabilities.office_pdf_preview,
                workspace_search: self.capabilities.workspace_search,
                workspace_search_folders: self.capabilities.workspace_search_folders,
                pinned_folders: self.capabilities.pinned_folders,
                collections: self.capabilities.collections,
                office_max_src_bytes: self.capabilities.office_max_src_bytes,
                office_max_pdf_bytes: self.capabilities.office_max_pdf_bytes,
                office_timeout_secs: self.capabilities.office_timeout_secs,
                temp_upload: self.capabilities.temp_upload,
                session_manager: self.capabilities.session_manager,
                session_scan_tasks: self.capabilities.session_scan_tasks,
            },
        }
    }

    /// User roots only, in the display shape. The synthetic temp root is
    /// surfaced separately via `temp_root_name` and must never appear here:
    /// `roots` feeds the root selector, directory tree, search scopes,
    /// restore-position logic, and the settings/resource endpoints — none of
    /// which apply to a scratch upload folder.
    fn roots_info(&self) -> Vec<RootInfo> {
        self.roots
            .iter()
            .map(|r| RootInfo {
                name: r.name.clone(),
                path_display: r.path.clone(),
                enabled: r.enabled,
                pinned_folders: r.pinned_folders.clone(),
            })
            .collect()
    }

    /// User roots only — the synthetic temp root is not a manageable
    /// resource, so the settings/resource endpoints must not list it (the
    /// Transfer view gets it via `temp_root_name`).
    pub fn to_resource_revision(&self) -> ResourceRevision {
        ResourceRevision {
            agent_id: self.agent_id.clone(),
            resource_revision: self.resource_revision,
            roots: self.roots_info(),
        }
    }
}

/// Subset of agent capabilities exposed to the frontend for UI gating.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AgentCapabilitiesInfo {
    pub port_forward: bool,
    pub switchboard: bool,
    pub office_pdf_preview: bool,
    pub office_max_src_bytes: Option<u64>,
    pub office_max_pdf_bytes: Option<u64>,
    pub office_timeout_secs: Option<u64>,
    pub workspace_search: bool,
    pub workspace_search_folders: bool,
    pub pinned_folders: bool,
    pub collections: bool,
    pub temp_upload: bool,
    #[serde(default)]
    pub session_manager: bool,
    #[serde(default)]
    pub session_scan_tasks: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AgentInfoResponse {
    pub registration_id: uuid::Uuid,
    pub forwards_revision: u64,
    pub forwards: Vec<filebox_protocol::forwards::ForwardConfig>,
    pub pending_forwards_update: bool,
    pub id: String,
    pub name: String,
    pub status: String,
    pub last_seen: u64,
    pub rtt_ms: Option<u64>,
    pub inflight: u32,
    pub resource_revision: u64,
    pub pending_resource_update: bool,
    pub last_config_error: Option<String>,
    pub roots: Vec<RootInfo>,
    /// Name of the synthetic temp-upload root (present when the agent
    /// advertises one and no user root shadows the name). Never part of
    /// `roots` — the temp folder is not a workspace root; the Transfer view
    /// renders it separately.
    pub temp_root_name: Option<String>,
    pub temp_target_id: Option<uuid::Uuid>,
    /// Agent-enforced per-file upload cap (bytes), when advertised.
    pub temp_max_file_bytes: Option<u64>,
    /// Canonical absolute path of the temp-upload folder on the agent, when
    /// advertised and not shadowed. Used by the Transfer view to copy paths.
    pub temp_root_path: Option<String>,
    pub collections_revision: u64,
    pub pending_collections_update: bool,
    pub collections: Vec<CollectionInfo>,
    pub capabilities: AgentCapabilitiesInfo,
}

pub struct AgentRegistry {
    agents: HashMap<String, AgentConnection>,
}

impl AgentRegistry {
    pub fn new() -> Self {
        Self {
            agents: HashMap::new(),
        }
    }

    pub fn register(
        &mut self,
        agent_id: String,
        name: String,
        sender: AgentSender,
        abort_notify: Arc<Notify>,
        resource_revision: u64,
        roots: Vec<RootConfig>,
        collections_revision: u64,
        collections: Vec<CollectionConfig>,
        capabilities: Capabilities,
        temp_root: Option<TempRootInfo>,
    ) {
        let now = Instant::now();
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();

        let connection_id = NEXT_CONNECTION_ID.fetch_add(1, Ordering::Relaxed);
        let agent = AgentConnection {
            forwards_revision: 0,
            forwards_desired_revision: 0,
            forwards: vec![],
            pending_forwards: None,
            agent_id: agent_id.clone(),
            name,
            connection_id, forward_generation: connection_id,
            forward_instance: None, forward_epoch: uuid::Uuid::new_v4(), forward_until: None,
            sender,
            session_pool: Arc::new(crate::session_proxy::SessionPool::new()),
            link: Default::default(),
            control_quality: filebox_protocol::tunnel_resume::Quality::new(Default::default()),
            abort_notify,
            status: AgentStatus::Online,
            last_seen: now,
            last_pong: None,
            inbound_activity: Arc::new(AtomicBool::new(false)),
            probes: VecDeque::new(),
            rtt_ms: None,
            resource_revision,
            roots,
            temp_root,
            registration_id: uuid::Uuid::new_v4(),
            collections_revision,
            collections,
            capabilities,
            pending_update: None,
            pending_resource_request: None,
            pending_collections_update: None,
            pending_collection_request: None,
            inflight_requests: 0,
            connected_at: epoch,
            last_config_error: None,
            config_error_from_forwards: false,
        };

        if let Some(previous) = self.agents.insert(agent_id, agent) {
            previous.session_pool.close();
        }
    }

    /// If there's a live entry for `agent_id`, signal its read loop to exit.
    /// Used by the new connection's setup to abort a stuck old read loop
    /// that's blocked on `ws_stream.next()` waiting for a TCP timeout.
    pub fn notify_old_connection_abort(&self, agent_id: &str) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.abort_notify.notify_one();
            true
        } else {
            false
        }
    }

    /// Mark an agent offline, but only if the registry entry still belongs
    /// to the connection that's calling this. Reconnects race with the old
    /// connection's TCP-timeout cleanup: if a new connection has already
    /// replaced this entry (different sender channel), we must NOT mark it
    /// offline — that would silently break the live connection.
    pub fn unregister(
        &mut self,
        agent_id: &str,
        caller_sender: &AgentSender,
    ) {
        if let Some(agent) = self.agents.get(agent_id) {
            if agent.sender.same_channel(caller_sender) {
                if let Some(agent) = self.agents.get_mut(agent_id) {
                    agent.status = AgentStatus::Offline;
                    agent.session_pool.close();
                }
            }
        }
    }

    pub fn get(&self, agent_id: &str) -> Option<&AgentConnection> {
        self.agents.get(agent_id)
    }

    pub fn get_mut(&mut self, agent_id: &str) -> Option<&mut AgentConnection> {
        self.agents.get_mut(agent_id)
    }

    pub fn is_current_connection(&self, agent_id: &str, connection_id: u64) -> bool {
        self.agents
            .get(agent_id)
            .is_some_and(|agent| agent.connection_id == connection_id)
    }

    pub fn list_all(&self) -> Vec<AgentInfoResponse> {
        self.agents.values().map(|a| a.to_info()).collect()
    }

    pub fn update_heartbeats(&mut self) {
        let now = Instant::now();
        for agent in self.agents.values_mut() {
            if agent.status == AgentStatus::Offline {
                continue;
            }

            if agent.inbound_activity.swap(false, Ordering::Relaxed) {
                agent.last_seen = now;
                agent.status = AgentStatus::Online;
            }
            let elapsed = now.duration_since(agent.last_seen);

            if elapsed > agent.link.hub_idle() {
                agent.status = AgentStatus::Offline;
                agent.session_pool.close();
                // Trigger normal connection cleanup and start the bounded
                // forwarding grace period even if the reader is still alive.
                agent.abort_notify.notify_one();
            } else if elapsed > Duration::from_secs(45) {
                agent.status = AgentStatus::Slow;
            }

        }
    }

    pub fn send_ping(&mut self, agent_id: &str) -> bool {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            // Sixteen 15-second intervals cover the longest idle profile.
            // Do not grow the queue or misattribute delayed replies.
            if agent.status != AgentStatus::Offline && agent.probes.len() < 16 {
                let ping = match (agent.forward_instance, agent.rtt_ms) {
                    (Some(_), Some(measured_ms)) => HubMessage::TunnelProbe { measured_ms },
                    _ => HubMessage::Ping,
                };
                if agent.sender.try_send(ping).is_ok() {
                    agent.probes.push_back(Instant::now());
                    return true;
                }
            }
        }
        false
    }

    pub fn record_pong(&mut self, agent_id: &str) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            let now = Instant::now();
            agent.last_pong = Some(now);
            agent.last_seen = now;
            if let Some(sent) = agent.probes.pop_front() {
                let elapsed = now.saturating_duration_since(sent);
                agent.rtt_ms = Some(elapsed.as_millis() as u64);
                if agent.forward_instance.is_some() {
                    agent.control_quality.observe(elapsed);
                    agent.link = agent.control_quality.current();
                }
            }
            if agent.status == AgentStatus::Slow {
                agent.status = AgentStatus::Online;
            }
        }
    }

    pub fn record_pong_for_connection(&mut self, agent_id: &str, connection_id: u64) -> bool {
        if !self.is_current_connection(agent_id, connection_id) {
            return false;
        }
        self.record_pong(agent_id);
        true
    }

    pub fn update_resources(
        &mut self,
        agent_id: &str,
        revision: u64,
        roots: Vec<RootConfig>,
    ) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            if revision < agent.resource_revision {
                return;
            }
            agent.resource_revision = revision;
            agent.roots = roots;
            agent.pending_update = None;
            agent.pending_resource_request = None;
            agent.last_config_error = None;
            agent.config_error_from_forwards = false;
        }
    }

    pub fn update_resources_for_connection(
        &mut self,
        agent_id: &str,
        connection_id: u64,
        revision: u64,
        roots: Vec<RootConfig>,
    ) -> bool {
        if !self.is_current_connection(agent_id, connection_id) {
            return false;
        }
        self.update_resources(agent_id, revision, roots);
        true
    }

    pub fn set_pending_update(&mut self, agent_id: &str, desired: DesiredResources) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            // Coalesce: replace with latest desired state
            agent.pending_update = Some(desired);
            agent.pending_resource_request = None;
        }
    }

    pub fn update_collections(
        &mut self,
        agent_id: &str,
        revision: u64,
        collections: Vec<CollectionConfig>,
    ) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            if revision < agent.collections_revision {
                return;
            }
            agent.collections_revision = revision;
            agent.collections = collections;
            agent.pending_collections_update = None;
            agent.pending_collection_request = None;
            agent.last_config_error = None;
            agent.config_error_from_forwards = false;
        }
    }

    pub fn update_collections_for_connection(
        &mut self,
        agent_id: &str,
        connection_id: u64,
        revision: u64,
        collections: Vec<CollectionConfig>,
    ) -> bool {
        if !self.is_current_connection(agent_id, connection_id) {
            return false;
        }
        self.update_collections(agent_id, revision, collections);
        true
    }

    pub fn set_pending_collections_update(
        &mut self,
        agent_id: &str,
        desired: DesiredCollections,
    ) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            agent.pending_collections_update = Some(desired);
            agent.pending_collection_request = None;
        }
    }

    pub fn set_config_error(&mut self, agent_id: &str, error: String) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            agent.last_config_error = Some(error);
            agent.config_error_from_forwards = false;
        }
    }

    /// Agent rejected a pending collections update — drop the queued desired state
    /// but keep the last applied collections mirror intact.
    pub fn reject_pending_collections_update(&mut self, agent_id: &str, error: String) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            agent.pending_collections_update = None;
            agent.pending_collection_request = None;
            agent.last_config_error = Some(error);
            agent.config_error_from_forwards = false;
        }
    }

    pub fn send_to_agent(&self, agent_id: &str, msg: HubMessage) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.sender.try_send(msg).is_ok()
        } else {
            false
        }
    }

}

#[cfg(test)]
mod tests {
    use super::*;
    use filebox_protocol::resources::Capabilities;
    use tokio::sync::mpsc;

    // Keep the receiver alive for the lifetime of the test by leaking it.
    // The sender returned here always has a live consumer, so send_to_agent
    // reports success until the receiver is explicitly dropped.
    fn make_sender() -> AgentSender {
        let (tx, rx) = mpsc::channel(AGENT_OUTBOUND_QUEUE_CAPACITY);
        std::mem::forget(rx);
        tx
    }

    fn register_simple(reg: &mut AgentRegistry, id: &str) -> AgentSender {
        let tx = make_sender();
        let notify = Arc::new(Notify::new());
        reg.register(
            id.to_string(),
            format!("agent-{}", id),
            tx.clone(),
            notify,
            0,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );
        tx
    }

    #[test]
    fn new_registry_starts_empty() {
        let reg = AgentRegistry::new();
        assert!(reg.list_all().is_empty());
    }

    #[test]
    fn temp_root_surfaces_in_info_alongside_user_roots() {
        let mut reg = AgentRegistry::new();
        let mut caps = Capabilities::default();
        caps.temp_upload = true;
        reg.register(
            "a1".to_string(),
            "agent-a1".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            0,
            vec![],
            0,
            vec![],
            caps,
            Some(TempRootInfo {
                name: "agent-temp-copied-file".to_string(),
                path: "/var/lib/filebox/temp/agent-temp-copied-file".to_string(),
                max_file_bytes: 1024,
                max_total_bytes: 4096,
            }),
        );
        let info = reg.get("a1").unwrap().to_info();
        assert!(info.capabilities.temp_upload);
        assert_eq!(info.temp_root_name.as_deref(), Some("agent-temp-copied-file"));
        assert_eq!(info.temp_max_file_bytes, Some(1024));
        assert_eq!(
            info.temp_root_path.as_deref(),
            Some("/var/lib/filebox/temp/agent-temp-copied-file")
        );
        // The temp root is surfaced via `temp_root_name` only — it must never
        // appear in `roots` (root selector / search scopes / settings).
        assert!(info.roots.is_empty(), "temp root must not be a workspace root");
    }

    #[test]
    fn temp_max_file_bytes_is_floored_by_hub_body_cap() {
        // The agent may advertise a large per-file cap, but the hub can never
        // relay more than its own body limit — the advertised value must
        // match what the hub actually enforces.
        let mut reg = AgentRegistry::new();
        let mut caps = Capabilities::default();
        caps.temp_upload = true;
        reg.register(
            "a1".to_string(),
            "agent-a1".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            0,
            vec![],
            0,
            vec![],
            caps,
            Some(TempRootInfo {
                name: "agent-temp-copied-file".to_string(),
                path: "/var/lib/filebox/temp/agent-temp-copied-file".to_string(),
                max_file_bytes: 200 * 1024 * 1024,
                max_total_bytes: 4096,
            }),
        );
        let info = reg.get("a1").unwrap().to_info();
        assert_eq!(
            info.temp_max_file_bytes,
            Some(crate::temp_proxy::TEMP_UPLOAD_MAX_BODY_BYTES as u64)
        );
    }

    #[test]
    fn temp_root_is_skipped_when_a_user_root_uses_the_name() {
        let mut reg = AgentRegistry::new();
        let mut caps = Capabilities::default();
        caps.temp_upload = true;
        reg.register(
            "a1".to_string(),
            "agent-a1".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            0,
            vec![RootConfig {
                name: "drop".to_string(),
                path: "/real/drop".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
            0,
            vec![],
            caps,
            Some(TempRootInfo {
                name: "drop".to_string(),
                path: "/data/temp/drop".to_string(),
                max_file_bytes: 1024,
                max_total_bytes: 4096,
            }),
        );
        let info = reg.get("a1").unwrap().to_info();
        // The user root wins; the synthetic root is not duplicated, and the
        // temp affordances are suppressed so the UI never offers temp actions
        // on the shadowing user root.
        assert_eq!(info.roots.len(), 1);
        assert_eq!(info.roots[0].name, "drop");
        assert_eq!(info.roots[0].path_display, "/real/drop");
        assert_eq!(info.temp_root_name, None);
        assert_eq!(info.temp_max_file_bytes, None);
        assert_eq!(info.temp_root_path, None);
        // The settings/resource shape never contains the synthetic root.
        let rev = reg.get("a1").unwrap().to_resource_revision();
        assert_eq!(rev.roots.len(), 1);
        assert_eq!(rev.roots[0].path_display, "/real/drop");
    }

    #[test]
    fn legacy_agent_without_temp_root_serializes_none_fields() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        let info = reg.get("a1").unwrap().to_info();
        assert!(!info.capabilities.temp_upload);
        assert_eq!(info.temp_root_name, None);
        assert_eq!(info.temp_max_file_bytes, None);
        assert_eq!(info.temp_root_path, None);
        assert!(info.roots.is_empty());
    }

    #[test]
    fn register_creates_online_agent() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        let agents = reg.list_all();
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].id, "a1");
        assert_eq!(agents[0].status, "online");
        assert_eq!(agents[0].resource_revision, 0);
        assert!(!agents[0].pending_resource_update);
    }

    #[test]
    fn register_replaces_existing_agent_with_same_id() {
        // Reconnection: same agent_id, new sender
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        let first_connected_at = reg.get("a1").unwrap().connected_at;

        // Re-register with a different name (simulating reconnect)
        std::thread::sleep(std::time::Duration::from_millis(1100));
        reg.register(
            "a1".to_string(),
            "new-name".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            5,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );

        let agent = reg.get("a1").unwrap();
        assert_eq!(agent.name, "new-name");
        assert_eq!(agent.resource_revision, 5);
        // Should NOT create duplicate
        assert_eq!(reg.list_all().len(), 1);
        let _ = first_connected_at;
    }

    #[test]
    fn unregister_marks_agent_offline_but_keeps_record() {
        let mut reg = AgentRegistry::new();
        let tx = register_simple(&mut reg, "a1");

        reg.unregister("a1", &tx);

        let agent = reg.get("a1").expect("agent record must persist after unregister");
        assert_eq!(agent.status, AgentStatus::Offline);
    }

    #[test]
    fn unregister_unknown_agent_is_noop() {
        let mut reg = AgentRegistry::new();
        let tx = make_sender();
        reg.unregister("nonexistent", &tx);
        // Should not panic
    }

    #[test]
    fn unregister_does_not_offline_reconnected_agent() {
        // Regression: reconnect race. The OLD connection's cleanup calls
        // unregister AFTER the new connection has already replaced the
        // registry entry. The new entry has a different sender channel, so
        // unregister must NOT mark it offline — otherwise the live new
        // connection silently appears offline to the hub.
        let mut reg = AgentRegistry::new();
        let old_tx = register_simple(&mut reg, "a1");

        // Simulate reconnect: same agent_id, fresh sender
        let new_tx = make_sender();
        let new_notify = Arc::new(Notify::new());
        reg.register(
            "a1".to_string(),
            "reconnected".to_string(),
            new_tx,
            new_notify,
            5,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );

        // Old connection's cleanup runs NOW (after the new register)
        reg.unregister("a1", &old_tx);

        let agent = reg.get("a1").expect("agent record must persist");
        assert_eq!(
            agent.status,
            AgentStatus::Online,
            "new connection must remain Online after old connection cleanup"
        );
        assert_eq!(agent.name, "reconnected");
        assert_eq!(agent.resource_revision, 5);
    }

    #[tokio::test]
    async fn notify_old_connection_abort_wakes_waiters_before_replacement() {
        // When a new connection registers for an agent_id that already has a
        // live entry, the hub calls notify_old_connection_abort() to make
        // the old read loop exit. Verify the notify actually fires.
        let mut reg = AgentRegistry::new();
        let old_notify = Arc::new(Notify::new());
        reg.register(
            "a1".to_string(),
            "first".to_string(),
            make_sender(),
            old_notify.clone(),
            0,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );

        // Spawn a task that waits on the old notify (simulating the old
        // handle_socket's read-loop select! arm).
        let waiter = old_notify.clone();
        let task = tokio::spawn(async move {
            waiter.notified().await;
        });

        // Yield once to let the task reach notified().
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;

        assert!(
            reg.notify_old_connection_abort("a1"),
            "must report true when an entry exists"
        );

        // The waiting task should complete shortly.
        tokio::time::timeout(std::time::Duration::from_secs(1), task)
            .await
            .expect("notified() must resolve after notify_old_connection_abort")
            .expect("task must not panic");

        // Unknown agent returns false (no-op).
        assert!(!reg.notify_old_connection_abort("ghost"));
    }

    #[test]
    fn get_returns_none_for_unknown_id() {
        let reg = AgentRegistry::new();
        assert!(reg.get("ghost").is_none());
    }

    #[test]
    fn list_all_reflects_current_state() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        register_simple(&mut reg, "a2");

        let agents = reg.list_all();
        assert_eq!(agents.len(), 2);
        let ids: Vec<_> = agents.iter().map(|a| a.id.as_str()).collect();
        assert!(ids.contains(&"a1"));
        assert!(ids.contains(&"a2"));
    }

    #[tokio::test(start_paused = true)]
    async fn data_activity_is_generation_scoped_and_watchdog_starts_cleanup() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        let activity = reg.get("a1").unwrap().inbound_activity.clone();
        reg.get_mut("a1").unwrap().last_seen = Instant::now() - Duration::from_secs(100);
        activity.store(true, Ordering::Relaxed);
        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Online);
        register_simple(&mut reg, "a1");
        let next = reg.get_mut("a1").unwrap();
        let notify = next.abort_notify.clone();
        next.last_seen = Instant::now() - Duration::from_secs(100);
        activity.store(true, Ordering::Relaxed);
        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Offline);
        tokio::time::timeout(Duration::from_secs(1), notify.notified()).await.unwrap();
    }

    #[test]
    fn delayed_probe_replies_are_consumed_in_send_order_and_bounded() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        for _ in 0..16 { assert!(reg.send_ping("a1")); }
        assert!(!reg.send_ping("a1"));
        let agent = reg.get_mut("a1").unwrap();
        agent.forward_instance = Some(uuid::Uuid::new_v4());
        agent.probes[0] = Instant::now() - Duration::from_secs(30);
        agent.probes[1] = Instant::now() - Duration::from_secs(15);
        reg.record_pong("a1");
        assert!(reg.get("a1").unwrap().rtt_ms.unwrap() >= 30000);
        reg.record_pong("a1");
        let agent = reg.get("a1").unwrap();
        assert!((15000..30000).contains(&agent.rtt_ms.unwrap()));
        assert_eq!(agent.link, filebox_protocol::link::LinkTiming::Extreme);
        assert_eq!(agent.probes.len(),14);
        assert!(reg.send_ping("a1"));
    }

    #[test]
    fn send_ping_returns_true_for_online_agent() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        assert!(reg.send_ping("a1"));
        assert_eq!(reg.get("a1").unwrap().probes.len(), 1);
    }

    #[test]
    fn send_ping_returns_false_for_offline_agent() {
        let mut reg = AgentRegistry::new();
        let tx = register_simple(&mut reg, "a1");
        reg.unregister("a1", &tx);

        assert!(!reg.send_ping("a1"));
    }

    #[test]
    fn send_ping_returns_false_for_unknown_agent() {
        let mut reg = AgentRegistry::new();
        assert!(!reg.send_ping("ghost"));
    }

    #[test]
    fn record_pong_sets_rtt_when_ping_was_sent() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        reg.send_ping("a1");
        std::thread::sleep(std::time::Duration::from_millis(10));
        reg.record_pong("a1");

        reg.update_heartbeats();
        let agent = reg.get("a1").unwrap();
        assert!(agent.rtt_ms.is_some(), "RTT must be set after pong");
        assert!(agent.probes.is_empty(), "pending probe cleared after pong");
    }

    #[test]
    fn record_pong_promotes_slow_agent_to_online() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        // Force slow status
        {
            let agent = reg.get_mut("a1").unwrap();
            agent.status = AgentStatus::Slow;
            // Make last_seen old enough to still be in slow window
            agent.last_seen = Instant::now() - Duration::from_secs(50);
        }
        reg.record_pong("a1");

        let agent = reg.get("a1").unwrap();
        assert_eq!(agent.status, AgentStatus::Online);
    }

    #[test]
    fn update_heartbeats_offlines_agent_missing_90s() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        // Simulate last_seen 95 seconds ago
        let agent = reg.get_mut("a1").unwrap();
        agent.last_seen = Instant::now() - Duration::from_secs(95);

        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Offline);
    }

    #[test]
    fn weak_link_stays_slow_until_the_same_deadline_as_the_socket() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        let link = filebox_protocol::link::LinkTiming::Slow;
        reg.get_mut("a1").unwrap().link = link;
        reg.get_mut("a1").unwrap().last_seen = Instant::now() - Duration::from_secs(95);
        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Slow);
        reg.get_mut("a1").unwrap().last_seen = Instant::now() - link.hub_idle() - Duration::from_secs(1);
        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Offline);
    }

    #[test]
    fn update_heartbeats_marks_slow_after_45s() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        let agent = reg.get_mut("a1").unwrap();
        agent.last_seen = Instant::now() - Duration::from_secs(50);

        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Slow);
    }

    #[test]
    fn update_heartbeats_keeps_online_when_recent() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Online);
    }

    #[test]
    fn update_heartbeats_does_not_revive_offline_agents() {
        let mut reg = AgentRegistry::new();
        let tx = register_simple(&mut reg, "a1");
        reg.unregister("a1", &tx);

        // Even with a fresh pong, offline agents must stay offline via update_heartbeats
        let agent = reg.get_mut("a1").unwrap();
        agent.last_seen = Instant::now();

        reg.update_heartbeats();
        assert_eq!(reg.get("a1").unwrap().status, AgentStatus::Offline);
    }

    #[test]
    fn update_resources_clears_pending_and_error() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        reg.set_pending_update(
            "a1",
            DesiredResources { roots: vec![] },
        );
        reg.set_config_error("a1", "previous error".to_string());

        reg.update_resources(
            "a1",
            3,
            vec![RootConfig {
                name: "r".to_string(),
                path: "/r".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
        );

        let agent = reg.get("a1").unwrap();
        assert_eq!(agent.resource_revision, 3);
        assert_eq!(agent.roots.len(), 1);
        assert!(agent.pending_update.is_none());
        assert!(agent.last_config_error.is_none());
    }

    #[test]
    fn reject_pending_collections_update_clears_pending_keeps_mirror() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        reg.set_pending_collections_update(
            "a1",
            DesiredCollections {
                collections: vec![CollectionConfig {
                    name: "bad".to_string(),
                    items: vec![],
                }],
            },
        );

        reg.reject_pending_collections_update("a1", "duplicate name".to_string());

        let agent = reg.get("a1").unwrap();
        assert!(agent.pending_collections_update.is_none());
        assert_eq!(
            agent.last_config_error.as_deref(),
            Some("duplicate name")
        );
        assert!(agent.collections.is_empty());
    }

    #[test]
    fn set_pending_update_coalesces_to_latest() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        let r1 = DesiredResources {
            roots: vec![RootConfig {
                name: "old".to_string(),
                path: "/old".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
        };
        let r2 = DesiredResources {
            roots: vec![RootConfig {
                name: "new".to_string(),
                path: "/new".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
        };

        reg.set_pending_update("a1", r1);
        reg.set_pending_update("a1", r2); // should replace, not append

        let agent = reg.get("a1").unwrap();
        let pending = agent.pending_update.as_ref().unwrap();
        assert_eq!(pending.roots.len(), 1);
        assert_eq!(pending.roots[0].name, "new");
    }

    #[test]
    fn set_config_error_stores_message() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        reg.set_config_error("a1", "bad path".to_string());
        assert_eq!(
            reg.get("a1").unwrap().last_config_error.as_deref(),
            Some("bad path")
        );
    }

    #[test]
    fn offline_pin_deltas_chain_onto_pending() {
        // Regression for P2: when the agent is offline, consecutive pin
        // deltas must accumulate in pending_update, not overwrite each other.
        // routes.rs::patch_root_handler bases its clone on the existing
        // pending_update (when present) rather than agent.roots, so a second
        // offline pin sees the first one already in the base and adds to it.
        // This test fixes the registry-level contract that the routes logic
        // depends on: set_pending_update with a chained desired state, then a
        // second set_pending_update built from that same pending base, produces
        // a pending containing BOTH pins.
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        // Seed the agent with a root that has no pins yet (the "last applied"
        // state, reflected in agent.roots).
        {
            let agent = reg.get_mut("a1").unwrap();
            agent.roots = vec![RootConfig {
                name: "demo".to_string(),
                path: "/demo".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }];
        }

        // Simulate the routes.rs offline flow: patch_root_handler reads
        // pending_update as the base (None first → agent.roots), applies the
        // pin_add delta, and set_pending_update stores it.
        let base1 = reg
            .get("a1")
            .and_then(|a| a.pending_update.as_ref().map(|p| p.roots.clone()))
            .unwrap_or_else(|| reg.get("a1").unwrap().roots.clone());
        let mut chained1 = base1;
        for r in chained1.iter_mut() {
            if r.name == "demo" && !r.pinned_folders.iter().any(|p| p == "/a") {
                r.pinned_folders.push("/a".to_string());
            }
        }
        reg.set_pending_update("a1", DesiredResources { roots: chained1 });

        // Second offline pin: patch_root_handler now reads the PENDING as the
        // base (which already has /a), adds /b, and set_pending_update stores.
        let base2 = reg
            .get("a1")
            .and_then(|a| a.pending_update.as_ref().map(|p| p.roots.clone()))
            .expect("pending must be present after first pin");
        let mut chained2 = base2;
        for r in chained2.iter_mut() {
            if r.name == "demo" && !r.pinned_folders.iter().any(|p| p == "/b") {
                r.pinned_folders.push("/b".to_string());
            }
        }
        reg.set_pending_update("a1", DesiredResources { roots: chained2 });

        // The pending state must now contain BOTH pins. The old whole-state-
        // replace bug would have left only /b (the second delta overwrote the
        // first because it was computed from agent.roots, which had no pins).
        let pending = reg
            .get("a1")
            .unwrap()
            .pending_update
            .as_ref()
            .expect("pending must be present");
        let demo = pending
            .roots
            .iter()
            .find(|r| r.name == "demo")
            .expect("demo root must be in pending");
        assert!(
            demo.pinned_folders.iter().any(|p| p == "/a"),
            "first offline pin /a must survive the second pin (chained, not overwritten)"
        );
        assert!(
            demo.pinned_folders.iter().any(|p| p == "/b"),
            "second offline pin /b must be present"
        );
    }

    #[test]
    fn pending_update_survives_re_register() {
        // Regression for P0: an offline-queued resource change (e.g. a pin edit
        // made while the agent was down) MUST survive re-registration. The hub's
        // ws.rs handle_socket captures the old pending_update before register()
        // and re-applies it after; this test pins the registry-level contract
        // that the ws.rs path depends on: set_pending_update on a live entry,
        // then register() a fresh entry (simulating reconnect) — the caller is
        // responsible for re-applying, so register() itself must NOT be what
        // preserves it (it resets to None). We assert the capture+re-apply
        // sequence works, mirroring the ws.rs flow exactly.
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        let desired = DesiredResources {
            roots: vec![RootConfig {
                name: "pinned".to_string(),
                path: "/p".to_string(),
                enabled: true,
                pinned_folders: vec!["/sub".to_string()],
            }],
        };
        reg.set_pending_update("a1", desired.clone());

        // Reconnect flow (as ws.rs does it): capture, register, re-apply.
        let captured = reg.get("a1").and_then(|a| a.pending_update.clone());
        reg.register(
            "a1".to_string(),
            "reconnected".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            0,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );
        // After register() the fresh entry has NO pending — this is the bug
        // surface, and exactly why ws.rs must re-apply rather than rely on
        // register().
        assert!(
            reg.get("a1").unwrap().pending_update.is_none(),
            "register() resets pending_update to None; ws.rs must re-apply"
        );
        if let Some(pending) = captured {
            reg.set_pending_update("a1", pending);
        }

        // Now the pending update must be present and intact, including pins.
        let agent = reg.get("a1").unwrap();
        let pending = agent
            .pending_update
            .as_ref()
            .expect("re-applied pending must be present");
        assert_eq!(pending.roots.len(), 1);
        assert_eq!(pending.roots[0].pinned_folders, vec!["/sub".to_string()]);
    }

    #[test]
    fn send_to_agent_delivers_message_to_online_agent() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");

        let sent = reg.send_to_agent(
            "a1",
            HubMessage::Error {
                message: "hi".to_string(),
            },
        );
        assert!(sent);
    }

    #[test]
    fn send_to_agent_returns_false_for_unknown_agent() {
        let reg = AgentRegistry::new();
        let sent = reg.send_to_agent(
            "ghost",
            HubMessage::Error {
                message: "x".to_string(),
            },
        );
        assert!(!sent);
    }

    #[test]
    fn to_info_includes_root_path_display() {
        let mut reg = AgentRegistry::new();
        reg.register(
            "a1".to_string(),
            "test".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            2,
            vec![
                RootConfig {
                    name: "r1".to_string(),
                    path: "/path/one".to_string(),
                    enabled: true,
                    pinned_folders: vec![],
                },
                RootConfig {
                    name: "r2".to_string(),
                    path: "/path/two".to_string(),
                    enabled: false,
                    pinned_folders: vec![],
                },
            ],
            0,
            vec![],
            Capabilities::default(),
            None,
        );

        let info = reg.get("a1").unwrap().to_info();
        assert_eq!(info.id, "a1");
        assert_eq!(info.roots.len(), 2);
        assert_eq!(info.roots[0].path_display, "/path/one");
        assert!(info.roots[0].enabled);
        assert!(!info.roots[1].enabled);
    }

    #[test]
    fn to_resource_revision_carries_revision_and_roots() {
        let mut reg = AgentRegistry::new();
        reg.register(
            "a1".to_string(),
            "test".to_string(),
            make_sender(),
            Arc::new(Notify::new()),
            7,
            vec![RootConfig {
                name: "x".to_string(),
                path: "/x".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
            0,
            vec![],
            Capabilities::default(),
            None,
        );

        let rev = reg.get("a1").unwrap().to_resource_revision();
        assert_eq!(rev.agent_id, "a1");
        assert_eq!(rev.resource_revision, 7);
        assert_eq!(rev.roots.len(), 1);
    }

    #[test]
    fn to_info_status_string_serializes() {
        let mut reg = AgentRegistry::new();
        let tx = register_simple(&mut reg, "a1");
        assert_eq!(reg.get("a1").unwrap().to_info().status, "online");

        reg.unregister("a1", &tx);
        assert_eq!(reg.get("a1").unwrap().to_info().status, "offline");
    }

    #[test]
    fn to_info_reflects_pending_flag() {
        let mut reg = AgentRegistry::new();
        register_simple(&mut reg, "a1");
        assert!(!reg.get("a1").unwrap().to_info().pending_resource_update);

        reg.set_pending_update("a1", DesiredResources { roots: vec![] });
        assert!(reg.get("a1").unwrap().to_info().pending_resource_update);
    }

    #[test]
    fn send_to_agent_detects_dropped_receiver() {
        let mut reg = AgentRegistry::new();
        let (tx, rx) = mpsc::channel::<HubMessage>(AGENT_OUTBOUND_QUEUE_CAPACITY);
        reg.register(
            "a1".to_string(),
            "test".to_string(),
            tx,
            Arc::new(Notify::new()),
            0,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );
        drop(rx); // simulate dead consumer

        let sent = reg.send_to_agent(
            "a1",
            HubMessage::Error {
                message: "x".to_string(),
            },
        );
        assert!(!sent, "must report false when receiver is gone");
    }

    #[test]
    fn send_to_agent_rejects_when_outbound_queue_is_full() {
        let mut reg = AgentRegistry::new();
        let (tx, _rx) = mpsc::channel::<HubMessage>(1);
        reg.register(
            "a1".to_string(),
            "test".to_string(),
            tx,
            Arc::new(Notify::new()),
            0,
            vec![],
            0,
            vec![],
            Capabilities::default(),
            None,
        );

        assert!(reg.send_to_agent("a1", HubMessage::Ping));
        assert!(
            !reg.send_to_agent("a1", HubMessage::Ping),
            "a bounded queue must fail fast instead of growing without limit"
        );
    }
}
