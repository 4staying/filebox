use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde::de::{Error as DeError, SeqAccess, Visitor};
use crate::ai_agents::{AiAgent, AiAgentOp, AiAgentBackendStatus};
use crate::resources::{
    Capabilities, CollectionConfig, FileStat, FsEntry, RootConfig, SysStats, TempRootInfo,
};
use crate::search::{SearchMode, SearchResult};

/// Max raw bytes per `FileChunk` over the Hub↔Agent WebSocket.
///
/// Kept well below the historical 4 MiB cap so a single frame is less likely
/// to stall a WS write past `WS_WRITE_TIMEOUT` on slow or jittery links.
/// Hub raw streams request at most this many bytes per round-trip; the agent
/// also clamps reads to this size when `length` is omitted or oversized.
pub const FILE_CHUNK_MAX_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OfficePreviewOutput {
    pub label: String,
    pub format: String,
    pub cache_key: String,
    pub size: u64,
}

// ── Agent → Hub ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentMessage {
    TunnelFailed { ticket: String, code: String },
    ForwardsApplied {
        req_id: String,
        forwards_revision: u64,
        forwards: Vec<crate::forwards::ForwardConfig>,
    },
    ForwardsRejected {
        req_id: String,
        error: String,
        message: String,
    },
    Auth {
        token: String,
    },
    Register {
        agent_id: Option<String>,
        name: String,
        resource_revision: u64,
        roots: Vec<RootConfig>,
        capabilities: Capabilities,
        /// Virtual collections persisted on this agent. Omitted by legacy agents.
        #[serde(default)]
        collections_revision: u64,
        #[serde(default)]
        collections: Vec<CollectionConfig>,
        #[serde(default)]
        forwards_revision: u64,
        #[serde(default)]
        forwards: Vec<crate::forwards::ForwardConfig>,
        /// Dedicated temp-upload folder (write-scoped scratch space). Absent on
        /// legacy agents and when the folder could not be initialized.
        #[serde(default)]
        temp_root: Option<TempRootInfo>,
    },
    Pong,
    Heartbeat,
    ResourcesApplied {
        req_id: String,
        agent_id: String,
        resource_revision: u64,
    },
    ResourcesRejected {
        req_id: String,
        agent_id: String,
        current_resource_revision: u64,
        error: String,
        message: String,
    },
    ResourcesUpdated {
        agent_id: String,
        resource_revision: u64,
        roots: Vec<RootConfig>,
    },
    CollectionsApplied {
        req_id: String,
        agent_id: String,
        collections_revision: u64,
    },
    CollectionsRejected {
        req_id: String,
        agent_id: String,
        current_collections_revision: u64,
        error: String,
        message: String,
    },
    CollectionsUpdated {
        agent_id: String,
        collections_revision: u64,
        collections: Vec<CollectionConfig>,
    },
    FsListResponse {
        req_id: String,
        items: Vec<FsEntry>,
        next_cursor: Option<String>,
        error: Option<String>,
    },
    FsStatResponse {
        req_id: String,
        stat: Option<FileStat>,
        error: Option<String>,
    },
    FileChunk {
        req_id: String,
        offset: u64,
        #[serde(with = "base64_bytes")]
        data: Vec<u8>,
        done: bool,
        error: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_size: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        modified: Option<String>,
    },
    Progress {
        req_id: String,
        phase: String,
        processed: u64,
        total: Option<u64>,
        message: Option<String>,
    },
    SysStatsResponse {
        req_id: String,
        stats: Option<SysStats>,
        error: Option<String>,
    },
    WorkspaceSearchResponse {
        req_id: String,
        result: Option<SearchResult>,
        error: Option<String>,
    },
    /// Office conversion result. `cache_key` / `size` retain the primary
    /// output for rolling-upgrade compatibility; `outputs` contains every
    /// derived PDF or per-sheet CSV.
    OfficeConvertResponse {
        req_id: String,
        cache_key: Option<String>,
        size: Option<u64>,
        #[serde(default)]
        outputs: Vec<OfficePreviewOutput>,
        error: Option<String>,
    },
    /// Terminal result of a temp upload: `name` + `size` describe the file
    /// actually written inside the dedicated temp folder (the agent may have
    /// resolved a name collision with a numeric suffix), or `error` carries a
    /// machine-readable `temp_*` code.
    TempUploadResponse {
        req_id: String,
        name: Option<String>,
        size: Option<u64>,
        error: Option<String>,
    },
    /// Result of a temp-folder cleanup: how many entries were removed and how
    /// many bytes that freed (regular files only).
    TempCleanupResponse {
        req_id: String,
        removed: u64,
        freed_bytes: u64,
        error: Option<String>,
    },
    AiAgentSettingsApplied {
        req_id: String,
        ai_agents: crate::resources::AiAgentsCapability,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Result of an AI agent operation.
    AiAgentResponse {
        req_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        status: Option<AiAgentBackendStatus>,
        #[serde(default)]
        agents: Vec<AiAgent>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<AiAgent>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
    },
}

mod base64_bytes {
    use super::*;
    use base64::Engine;
    use std::fmt;

    pub fn serialize<S>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        serializer.serialize_str(&encoded)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<Vec<u8>, D::Error>
    where
        D: Deserializer<'de>,
    {
        deserializer.deserialize_any(BytesVisitor)
    }

    struct BytesVisitor;

    impl<'de> Visitor<'de> for BytesVisitor {
        type Value = Vec<u8>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("base64 string or legacy JSON byte array")
        }

        fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
        where
            E: DeError,
        {
            base64::engine::general_purpose::STANDARD
                .decode(value)
                .map_err(E::custom)
        }

        fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
        where
            A: SeqAccess<'de>,
        {
            let mut bytes = Vec::with_capacity(seq.size_hint().unwrap_or(0));
            while let Some(byte) = seq.next_element::<u8>()? {
                bytes.push(byte);
            }
            Ok(bytes)
        }
    }
}

// ── Hub → Agent ──────────────────────────────────────────────────────────────

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HubMessage {
    TunnelOpen { ticket: String, port: u16, compression: bool },
    TunnelMuxOpen { ticket: String, compression: bool },
    ForwardsSetDesired {
        req_id: String,
        desired_revision: u64,
        forwards: Vec<crate::forwards::ForwardConfig>,
    },
    AuthResult {
        success: bool,
        agent_id: Option<String>,
    },
    Ping,
    ResourcesSetDesired {
        req_id: String,
        desired_revision: u64,
        roots: Vec<RootConfig>,
    },
    CollectionsSetDesired {
        req_id: String,
        desired_revision: u64,
        collections: Vec<CollectionConfig>,
    },
    AiAgentSettingsSet {
        req_id: String,
        enabled: bool,
        #[serde(default)]
        backend: Option<String>,
    },
    FsListRequest {
        req_id: String,
        root: String,
        path: String,
        limit: u32,
        cursor: Option<String>,
        /// When true, the agent skips files entirely and returns only
        /// directory entries (used by the directory-tree navigator). Omitting
        /// it (None) preserves the legacy full-listing behavior. The field is
        /// additive: old agents that don't know it simply ignore the unknown
        /// serde field and return everything, and old hubs never send it.
        #[serde(default)]
        dirs_only: Option<bool>,
    },
    FsStatRequest {
        req_id: String,
        root: String,
        path: String,
    },
    FileReadRequest {
        req_id: String,
        root: String,
        path: String,
        offset: u64,
        length: Option<u64>,
        /// When true, the agent replies with a compact binary WS `FileChunk`
        /// frame (with opportunistic zstd compression) instead of Base64 JSON.
        /// Omitted when false so older peers never see an unknown field.
        #[serde(default, skip_serializing_if = "is_false")]
        binary: bool,
    },
    Cancel {
        req_id: String,
    },
    Error {
        message: String,
    },
    SysStatsRequest {
        req_id: String,
    },
    /// In-process find (fd-like) / content (rg-like) search under one root.
    WorkspaceSearchRequest {
        req_id: String,
        mode: SearchMode,
        root: String,
        /// Subdirectory within the root to start from (default `/`).
        #[serde(default)]
        path: String,
        /// Find: case-insensitive name substring (empty = all names).
        /// Content: regex pattern (invalid regex → agent error).
        query: String,
        /// Extension filter without dots, e.g. `["rs","ts"]`. Empty = no filter.
        #[serde(default)]
        extensions: Vec<String>,
        /// Cap on returned hits (agent clamps to a hard max).
        #[serde(default)]
        max_results: Option<u32>,
        /// Content-mode ±context lines (default 10; ignored for find).
        #[serde(default)]
        context: Option<u32>,
        /// Path-component names to prune (e.g. `venv`, `renv`). From the UI
        /// per request — empty means do not skip by name.
        #[serde(default)]
        ignore: Vec<String>,
        /// Max directory depth under the search start (1 = that folder only).
        /// `None` / `0` = unlimited.
        #[serde(default)]
        max_depth: Option<u32>,
    },
    /// Convert an Office document under a root to PDF via external LibreOffice.
    OfficeConvertRequest {
        req_id: String,
        root: String,
        path: String,
        /// Ignore and replace an existing derived preview for this source.
        /// Used after the browser proves that a cached PDF cannot be decoded.
        #[serde(default)]
        force: bool,
    },
    /// Open a temp-upload session on the agent. The agent validates the name
    /// and quotas, then creates a private staging file. `total_size` must not
    /// exceed the agent's advertised `TempRootInfo.max_file_bytes`.
    TempUploadBegin {
        req_id: String,
        name: String,
        total_size: u64,
    },
    /// One chunk of a temp upload. Chunks MUST arrive at strictly increasing
    /// offsets (`offset == bytes already received`) — anything else aborts the
    /// upload with `temp_chunk_out_of_order`. The final chunk carries
    /// `done: true` and the agent then verifies the byte count before the
    /// file becomes visible in the temp folder.
    TempUploadChunk {
        req_id: String,
        offset: u64,
        #[serde(with = "base64_bytes")]
        data: Vec<u8>,
        done: bool,
    },
    /// Delete every entry inside the temp upload folder (the folder itself
    /// survives). One-click cleanup for the scratch space.
    TempCleanupRequest {
        req_id: String,
    },
    /// Drive the configured AI agent backend.
    AiAgentRequest {
        req_id: String,
        op: AiAgentOp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        backend: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(default)]
        keys: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lines: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        read_source: Option<crate::ai_agents::AiAgentReadSource>,
        #[serde(default)]
        ansi: bool,
        #[serde(default)]
        wait: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout_ms: Option<u64>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resources::{Capabilities, FileStat, FsEntry, FsEntryType, RootConfig};

    #[test]
    fn ansi_reads_are_opt_in_for_old_requests_and_agents() {
        let request: HubMessage = serde_json::from_value(serde_json::json!({
            "type": "ai_agent_request", "req_id": "read", "op": "read", "target": "t1"
        })).unwrap();
        assert!(matches!(request, HubMessage::AiAgentRequest { ansi: false, .. }));
        let features: crate::resources::AiAgentFeatures = serde_json::from_str("{}").unwrap();
        assert!(!features.read_ansi);
        assert!(!crate::resources::AiAgentFeatures::default().read_ansi);
    }

    fn round_trip_agent(msg: &AgentMessage) -> AgentMessage {
        let json = serde_json::to_string(msg).unwrap();
        serde_json::from_str(&json).unwrap()
    }

    fn round_trip_hub(msg: &HubMessage) -> HubMessage {
        let json = serde_json::to_string(msg).unwrap();
        serde_json::from_str(&json).unwrap()
    }

    #[test]
    fn agent_auth_round_trips() {
        let msg = AgentMessage::Auth {
            token: "agent_token_xyz".to_string(),
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::Auth { token } => assert_eq!(token, "agent_token_xyz"),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_register_round_trips_with_all_fields() {
        let msg = AgentMessage::Register {
            agent_id: Some("stable-uuid".to_string()),
            name: "Lab Server 1".to_string(),
            resource_revision: 42,
            roots: vec![RootConfig {
                name: "logs".to_string(),
                path: "/var/logs".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
            capabilities: Capabilities::default(),
            collections_revision: 0,
            collections: vec![],
            forwards_revision: 0, forwards: vec![],
            temp_root: None,
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::Register {
                agent_id,
                name,
                resource_revision,
                roots,
                capabilities,
                ..
            } => {
                assert_eq!(agent_id.as_deref(), Some("stable-uuid"));
                assert_eq!(name, "Lab Server 1");
                assert_eq!(resource_revision, 42);
                assert_eq!(roots.len(), 1);
                assert!(capabilities.fs_list);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_register_accepts_none_agent_id() {
        let msg = AgentMessage::Register {
            agent_id: None,
            name: "fresh".to_string(),
            resource_revision: 0,
            roots: vec![],
            capabilities: Capabilities::default(),
            collections_revision: 0,
            collections: vec![],
            forwards_revision: 0, forwards: vec![],
            temp_root: None,
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::Register { agent_id, .. } => assert!(agent_id.is_none()),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_file_chunk_round_trips_with_data() {
        let msg = AgentMessage::FileChunk {
            req_id: "req_1".to_string(),
            offset: 4096,
            data: vec![0xde, 0xad, 0xbe, 0xef],
            done: false,
            error: None,
            file_size: Some(100),
            modified: Some("2025-01-01T00:00:00Z".to_string()),
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::FileChunk {
                req_id,
                offset,
                data,
                done,
                error,
                file_size,
                modified,
            } => {
                assert_eq!(req_id, "req_1");
                assert_eq!(offset, 4096);
                assert_eq!(data, vec![0xde, 0xad, 0xbe, 0xef]);
                assert!(!done);
                assert!(error.is_none());
                assert_eq!(file_size, Some(100));
                assert_eq!(modified.as_deref(), Some("2025-01-01T00:00:00Z"));
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_file_chunk_serializes_data_as_base64_string() {
        let msg = AgentMessage::FileChunk {
            req_id: "req_1".to_string(),
            offset: 0,
            data: vec![0xde, 0xad, 0xbe, 0xef],
            done: true,
            error: None,
            file_size: None,
            modified: None,
        };

        let json = serde_json::to_value(&msg).unwrap();

        assert_eq!(json["data"], "3q2+7w==");
    }

    #[test]
    fn agent_file_chunk_accepts_legacy_json_byte_array() {
        let json = r#"{
            "type":"file_chunk",
            "req_id":"legacy",
            "offset":0,
            "data":[222,173,190,239],
            "done":true,
            "error":null
        }"#;

        let msg: AgentMessage = serde_json::from_str(json).unwrap();

        match msg {
            AgentMessage::FileChunk { data, .. } => {
                assert_eq!(data, vec![0xde, 0xad, 0xbe, 0xef]);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_resources_rejected_round_trips() {
        let msg = AgentMessage::ResourcesRejected {
            req_id: "req_99".to_string(),
            agent_id: "agent-1".to_string(),
            current_resource_revision: 5,
            error: "invalid_resource".to_string(),
            message: "Root '/etc' is not a directory".to_string(),
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::ResourcesRejected {
                req_id,
                agent_id,
                current_resource_revision,
                error,
                message,
            } => {
                assert_eq!(req_id, "req_99");
                assert_eq!(agent_id, "agent-1");
                assert_eq!(current_resource_revision, 5);
                assert_eq!(error, "invalid_resource");
                assert!(message.contains("not a directory"));
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_fs_list_response_with_error_field() {
        let msg = AgentMessage::FsListResponse {
            req_id: "req_err".to_string(),
            items: vec![],
            next_cursor: None,
            error: Some("Permission denied".to_string()),
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::FsListResponse { error, .. } => {
                assert_eq!(error.as_deref(), Some("Permission denied"));
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_sys_stats_response_round_trips() {
        let stats = crate::resources::SysStats {
            cpu_usage_percent: 10.0,
            mem_used_bytes: 100,
            mem_total_bytes: 200,
            swap_used_bytes: 0,
            swap_total_bytes: 0,
            load_avg: [0.0, 0.0, 0.0],
            uptime_secs: 0,
            boot_time: 0,
            top_processes: vec![],
            total_processes: 0,
            top_users: vec![],
            user_totals: crate::resources::UserTotals {
                user_count: 0,
                total_cpu_usage: 0.0,
                total_mem_bytes: 0,
                total_processes: 0,
            },
        };
        let msg = AgentMessage::SysStatsResponse {
            req_id: "r".to_string(),
            stats: Some(stats),
            error: None,
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::SysStatsResponse { stats, .. } => {
                assert!(stats.is_some());
                assert_eq!(stats.unwrap().cpu_usage_percent, 10.0);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn office_convert_request_response_round_trips() {
        let req = HubMessage::OfficeConvertRequest {
            req_id: "oc1".into(),
            root: "docs".into(),
            path: "/report.docx".into(),
            force: false,
        };
        let back = round_trip_hub(&req);
        match back {
            HubMessage::OfficeConvertRequest {
                root,
                path,
                force,
                ..
            } => {
                assert_eq!(root, "docs");
                assert_eq!(path, "/report.docx");
                assert!(!force);
            }
            _ => panic!("wrong variant"),
        }

        let resp = AgentMessage::OfficeConvertResponse {
            req_id: "oc1".into(),
            cache_key: Some("abc123".into()),
            size: Some(4096),
            outputs: vec![OfficePreviewOutput {
                label: "Document".into(),
                format: "pdf".into(),
                cache_key: "abc123".into(),
                size: 4096,
            }],
            error: None,
        };
        let back = round_trip_agent(&resp);
        match back {
            AgentMessage::OfficeConvertResponse {
                cache_key,
                size,
                outputs,
                error,
                ..
            } => {
                assert_eq!(cache_key.as_deref(), Some("abc123"));
                assert_eq!(size, Some(4096));
                assert_eq!(outputs.len(), 1);
                assert_eq!(outputs[0].format, "pdf");
                assert!(error.is_none());
            }
            _ => panic!("wrong variant"),
        }

        let legacy: AgentMessage = serde_json::from_value(serde_json::json!({
            "type": "office_convert_response",
            "req_id": "oc-old",
            "cache_key": "abc123",
            "size": 4096,
            "error": null
        }))
        .unwrap();
        match legacy {
            AgentMessage::OfficeConvertResponse { outputs, .. } => {
                assert!(outputs.is_empty());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn office_convert_request_defaults_force_for_older_hubs() {
        let raw = r#"{
            "type": "office_convert_request",
            "req_id": "oc-old",
            "root": "docs",
            "path": "/report.pptx"
        }"#;
        let message: HubMessage = serde_json::from_str(raw).unwrap();
        match message {
            HubMessage::OfficeConvertRequest { force, .. } => assert!(!force),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn older_agents_ignore_the_new_office_force_field() {
        #[derive(serde::Deserialize)]
        #[serde(tag = "type", rename_all = "snake_case")]
        enum LegacyHubMessage {
            OfficeConvertRequest {
                req_id: String,
                root: String,
                path: String,
            },
        }

        let request = HubMessage::OfficeConvertRequest {
            req_id: "oc-new".into(),
            root: "docs".into(),
            path: "/report.pptx".into(),
            force: true,
        };
        let raw = serde_json::to_string(&request).unwrap();
        let legacy: LegacyHubMessage = serde_json::from_str(&raw).unwrap();
        match legacy {
            LegacyHubMessage::OfficeConvertRequest { req_id, root, path } => {
                assert_eq!(req_id, "oc-new");
                assert_eq!(root, "docs");
                assert_eq!(path, "/report.pptx");
            }
        }
    }

    #[test]
    fn workspace_search_request_response_round_trips() {
        let req = HubMessage::WorkspaceSearchRequest {
            req_id: "s1".into(),
            mode: crate::search::SearchMode::Content,
            root: "data".into(),
            path: "/src".into(),
            query: "TODO".into(),
            extensions: vec!["rs".into()],
            max_results: Some(50),
            context: Some(10),
            ignore: vec!["venv".into(), "renv".into()],
            max_depth: Some(4),
        };
        let back = round_trip_hub(&req);
        match back {
            HubMessage::WorkspaceSearchRequest {
                mode,
                query,
                extensions,
                context,
                ignore,
                max_depth,
                ..
            } => {
                assert_eq!(mode, crate::search::SearchMode::Content);
                assert_eq!(query, "TODO");
                assert_eq!(extensions, vec!["rs"]);
                assert_eq!(context, Some(10));
                assert_eq!(ignore, vec!["venv", "renv"]);
                assert_eq!(max_depth, Some(4));
            }
            _ => panic!("wrong variant"),
        }

        // Older clients omit ignore/max_depth — defaults apply.
        let legacy = serde_json::json!({
            "type": "workspace_search_request",
            "req_id": "s2",
            "mode": "find",
            "root": "data",
            "query": "x",
        });
        let legacy_back: HubMessage = serde_json::from_value(legacy).unwrap();
        match legacy_back {
            HubMessage::WorkspaceSearchRequest {
                ignore,
                max_depth,
                ..
            } => {
                assert!(ignore.is_empty());
                assert_eq!(max_depth, None);
            }
            _ => panic!("wrong variant"),
        }

        let resp = AgentMessage::WorkspaceSearchResponse {
            req_id: "s1".into(),
            result: Some(crate::search::SearchResult {
                hits: vec![crate::search::SearchHit {
                    root: "data".into(),
                    path: "/src/main.rs".into(),
                    line: Some(12),
                    context: vec![crate::search::SearchContextLine {
                        line: 12,
                        text: "TODO".into(),
                        is_match: true,
                    }],
                    is_dir: false,
                }],
                truncated: false,
                scanned: 3,
            }),
            error: None,
        };
        let back = round_trip_agent(&resp);
        match back {
            AgentMessage::WorkspaceSearchResponse { result, .. } => {
                let r = result.expect("result");
                assert_eq!(r.hits.len(), 1);
                assert_eq!(r.hits[0].line, Some(12));
                assert!(!r.hits[0].is_dir);
                assert_eq!(r.scanned, 3);
            }
            _ => panic!("wrong variant"),
        }

        // Folder search mode + is_dir hit round-trip cleanly.
        let folder_req = HubMessage::WorkspaceSearchRequest {
            req_id: "s3".into(),
            mode: crate::search::SearchMode::Folders,
            root: "data".into(),
            path: "/".into(),
            query: "components".into(),
            extensions: vec![],
            max_results: Some(200),
            context: Some(0),
            ignore: vec!["node_modules".into()],
            max_depth: Some(3),
        };
        match round_trip_hub(&folder_req) {
            HubMessage::WorkspaceSearchRequest { mode, query, .. } => {
                assert_eq!(mode, crate::search::SearchMode::Folders);
                assert_eq!(query, "components");
            }
            _ => panic!("wrong variant"),
        }
        let folder_resp = AgentMessage::WorkspaceSearchResponse {
            req_id: "s3".into(),
            result: Some(crate::search::SearchResult {
                hits: vec![crate::search::SearchHit {
                    root: "data".into(),
                    path: "/src/components".into(),
                    line: None,
                    context: vec![],
                    is_dir: true,
                }],
                truncated: false,
                scanned: 12,
            }),
            error: None,
        };
        match round_trip_agent(&folder_resp) {
            AgentMessage::WorkspaceSearchResponse { result, .. } => {
                let r = result.expect("result");
                assert_eq!(r.hits.len(), 1);
                assert!(r.hits[0].is_dir);
                assert_eq!(r.hits[0].path, "/src/components");
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_auth_result_success_round_trips() {
        let msg = HubMessage::AuthResult {
            success: true,
            agent_id: Some("assigned-id".to_string()),
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::AuthResult { success, agent_id } => {
                assert!(success);
                assert_eq!(agent_id.as_deref(), Some("assigned-id"));
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_auth_result_failure_round_trips() {
        let msg = HubMessage::AuthResult {
            success: false,
            agent_id: None,
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::AuthResult { success, agent_id } => {
                assert!(!success);
                assert!(agent_id.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_resources_set_desired_round_trips() {
        let msg = HubMessage::ResourcesSetDesired {
            req_id: "res_1".to_string(),
            desired_revision: 7,
            roots: vec![
                RootConfig {
                    name: "a".to_string(),
                    path: "/a".to_string(),
                    enabled: true,
                    pinned_folders: vec![],
                },
                RootConfig {
                    name: "b".to_string(),
                    path: "/b".to_string(),
                    enabled: false,
                    pinned_folders: vec![],
                },
            ],
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::ResourcesSetDesired {
                req_id,
                desired_revision,
                roots,
            } => {
                assert_eq!(req_id, "res_1");
                assert_eq!(desired_revision, 7);
                assert_eq!(roots.len(), 2);
                assert!(roots[0].enabled);
                assert!(!roots[1].enabled);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_file_read_request_round_trips() {
        // With length
        let msg = HubMessage::FileReadRequest {
            req_id: "f1".to_string(),
            root: "docs".to_string(),
            path: "sub/file.txt".to_string(),
            offset: 100,
            length: Some(200),
            binary: false,
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(!json.contains("\"binary\""), "binary=false must be omitted for rolling upgrades");
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::FileReadRequest {
                req_id,
                root,
                path,
                offset,
                length,
                binary,
            } => {
                assert_eq!(req_id, "f1");
                assert_eq!(root, "docs");
                assert_eq!(path, "sub/file.txt");
                assert_eq!(offset, 100);
                assert_eq!(length, Some(200));
                assert!(!binary);
            }
            _ => panic!("wrong variant"),
        }

        // Without length (read to end) and with binary=true
        let msg = HubMessage::FileReadRequest {
            req_id: "f2".to_string(),
            root: "docs".to_string(),
            path: "p".to_string(),
            offset: 0,
            length: None,
            binary: true,
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::FileReadRequest { length, binary, .. } => {
                assert!(length.is_none());
                assert!(binary);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_fs_list_request_with_cursor_round_trips() {
        let msg = HubMessage::FsListRequest {
            req_id: "l".to_string(),
            root: "r".to_string(),
            path: "p".to_string(),
            limit: 50,
            cursor: Some("next-page-token".to_string()),
            dirs_only: None,
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::FsListRequest {
                req_id,
                root,
                path,
                limit,
                cursor,
                dirs_only,
            } => {
                assert_eq!(req_id, "l");
                assert_eq!(root, "r");
                assert_eq!(path, "p");
                assert_eq!(limit, 50);
                assert_eq!(cursor.as_deref(), Some("next-page-token"));
                assert!(dirs_only.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_cancel_round_trips() {
        let msg = HubMessage::Cancel {
            req_id: "cancel_me".to_string(),
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::Cancel { req_id } => assert_eq!(req_id, "cancel_me"),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_message_tag_is_snake_case() {
        let msg = AgentMessage::Pong;
        let json = serde_json::to_string(&msg).unwrap();
        assert_eq!(json, "{\"type\":\"pong\"}");
    }

    #[test]
    fn hub_message_tag_is_snake_case() {
        let msg = HubMessage::Ping;
        let json = serde_json::to_string(&msg).unwrap();
        assert_eq!(json, "{\"type\":\"ping\"}");
    }

    #[test]
    fn agent_progress_round_trips() {
        let msg = AgentMessage::Progress {
            req_id: "p".to_string(),
            phase: "reading".to_string(),
            processed: 1024,
            total: Some(4096),
            message: Some("halfway".to_string()),
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::Progress {
                phase,
                processed,
                total,
                message,
                ..
            } => {
                assert_eq!(phase, "reading");
                assert_eq!(processed, 1024);
                assert_eq!(total, Some(4096));
                assert_eq!(message.as_deref(), Some("halfway"));
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn ai_agents_messages_round_trip_and_tags_are_frozen() {
        let old_backend: crate::resources::AiAgentBackendInfo = serde_json::from_value(
            serde_json::json!({"kind": "legacy", "version": "1.0"}),
        ).unwrap();
        assert_eq!(old_backend.features, crate::resources::AiAgentFeatures::default());
        assert_eq!(
            serde_json::from_value::<crate::resources::AiAgentBackendInfo>(
                serde_json::to_value(&old_backend).unwrap(),
            ).unwrap(),
            old_backend,
        );

        let req = HubMessage::AiAgentRequest {
            req_id: "h1".into(),
            op: crate::ai_agents::AiAgentOp::Status,
            backend: None,
            target: None,
            text: None,
            keys: Vec::new(),
            lines: None,
            read_source: None,
            ansi: false,
            wait: false,
            timeout_ms: None,
        };
        assert_eq!(serde_json::to_value(&req).unwrap()["type"], "ai_agent_request");
        assert!(serde_json::to_value(&req).unwrap().get("backend").is_none());
        match round_trip_hub(&req) {
            HubMessage::AiAgentRequest { req_id, op, backend, .. } => {
                assert_eq!(req_id, "h1");
                assert_eq!(op, crate::ai_agents::AiAgentOp::Status);
                assert!(backend.is_none());
            }
            _ => panic!("wrong variant"),
        }

        let bound_req = HubMessage::AiAgentRequest {
            req_id: "h2".into(),
            op: crate::ai_agents::AiAgentOp::Status,
            backend: Some("herdr".into()),
            target: None,
            text: None,
            keys: Vec::new(),
            lines: None,
            read_source: None,
            ansi: false,
            wait: false,
            timeout_ms: None,
        };
        assert_eq!(serde_json::to_value(&bound_req).unwrap()["backend"], "herdr");
        match round_trip_hub(&bound_req) {
            HubMessage::AiAgentRequest { backend, .. } => {
                assert_eq!(backend.as_deref(), Some("herdr"));
            }
            _ => panic!("wrong variant"),
        }

        let resp = AgentMessage::AiAgentResponse {
            req_id: "h1".into(),
            error: None,
            status: Some(crate::ai_agents::AiAgentBackendStatus {
                installed: true,
                reachable: true,
                version: Some("1.2.3".into()),
                message: None,
            }),
            agents: vec![crate::ai_agents::AiAgent {
                target: "reviewer".into(),
                name: Some("reviewer".into()),
                kind: Some("codex".into()),
                status: crate::ai_agents::AiAgentStatus::Working,
                completion_seq: None,
                id: "w1:p2".into(),
                scope: "w1".into(),
                cwd: Some("/repo".into()),
                title: None,
                focused: false,
            }],
            agent: None,
            output: None,
        };
        assert_eq!(serde_json::to_value(&resp).unwrap()["type"], "ai_agent_response");
        match round_trip_agent(&resp) {
            AgentMessage::AiAgentResponse { req_id, agents, status, .. } => {
                assert_eq!(req_id, "h1");
                assert_eq!(agents.len(), 1);
                assert_eq!(agents[0].target, "reviewer");
                assert!(status.unwrap().reachable);
            }
            _ => panic!("wrong variant"),
        }

        let legacy = serde_json::json!({
            "fs_list": true,
            "fs_stat": true,
            "fs_read_range": true,
            "image_preview": false,
            "pdf_preview": false,
            "serve_dir": false,
            "resource_management": true,
            "sys_stats": true
        });
        let caps: Capabilities = serde_json::from_value(legacy).unwrap();
        assert!(caps.ai_agents.is_none());
    }

    #[test]
    fn agent_message_unknown_type_is_rejected() {
        let result: Result<AgentMessage, _> = serde_json::from_str("{\"type\":\"bogus\"}");
        assert!(result.is_err());
    }

    #[test]
    fn removed_terminal_messages_are_rejected() {
        let mut payload = serde_json::json!({
            "req_id": "shell", "session_id": "shell", "cols": 80, "rows": 24,
            "agent_totp_code": "123456", "data": "aGk=", "seq": 1,
            "error": null, "reason": null, "replay_bytes": 0,
            "input_ack": true, "sessions": []
        });
        for tag in [
            "terminal_open", "terminal_attach", "terminal_detach", "terminal_input",
            "terminal_resize", "terminal_close", "terminal_list_request",
        ] {
            payload["type"] = tag.into();
            assert!(serde_json::from_value::<HubMessage>(payload.clone()).is_err(), "{tag}");
        }
        for tag in [
            "terminal_opened", "terminal_output", "terminal_input_ack",
            "terminal_closed", "terminal_list_response",
        ] {
            payload["type"] = tag.into();
            assert!(serde_json::from_value::<AgentMessage>(payload.clone()).is_err(), "{tag}");
        }
    }

    #[test]
    fn legacy_terminal_capabilities_are_ignored_without_losing_ai_agents() {
        let mut value = serde_json::to_value(Capabilities::default()).unwrap();
        for key in ["terminal", "terminal_agent_2fa", "terminal_manage", "terminal_persistent"] {
            value[key] = true.into();
        }
        value["ai_agents"] = serde_json::json!({
            "available": true,
            "backend": "herdr",
            "version": "1.2.3",
            "settings": { "enabled": true, "environment_override": null }
        });
        let caps: Capabilities = serde_json::from_value(value).unwrap();
        assert!(caps.ai_agents.as_ref().unwrap().available);
        let encoded = serde_json::to_value(caps).unwrap();
        assert!(!encoded.as_object().unwrap().keys().any(|key| key.starts_with("terminal")));
    }

    #[test]
    fn hub_message_unknown_type_is_rejected() {
        let result: Result<HubMessage, _> = serde_json::from_str("{\"type\":\"bogus\"}");
        assert!(result.is_err());
    }

    #[test]
    fn fs_entry_with_denied_flag_round_trips() {
        let entry = FsEntry {
            name: ".env".to_string(),
            entry_type: FsEntryType::File,
            size: None,
            modified: None,
            denied: true,
        };
        let json = serde_json::to_string(&entry).unwrap();
        let back: FsEntry = serde_json::from_str(&json).unwrap();
        assert!(back.denied);
        assert_eq!(back.entry_type, FsEntryType::File);
    }

    #[test]
    fn file_stat_with_permissions_round_trips() {
        let stat = FileStat {
            path: "x.txt".to_string(),
            entry_type: FsEntryType::File,
            size: 10,
            modified: Some("2025-01-01T00:00:00Z".to_string()),
            permissions: Some("644".to_string()),
            denied: false,
        };
        let json = serde_json::to_string(&stat).unwrap();
        let back: FileStat = serde_json::from_str(&json).unwrap();
        assert_eq!(back.path, "x.txt");
        assert_eq!(back.size, 10);
        assert_eq!(back.permissions.as_deref(), Some("644"));
    }

    #[test]
    fn agent_resources_applied_round_trips() {
        let msg = AgentMessage::ResourcesApplied {
            req_id: "r1".to_string(),
            agent_id: "a1".to_string(),
            resource_revision: 9,
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::ResourcesApplied {
                req_id,
                agent_id,
                resource_revision,
            } => {
                assert_eq!(req_id, "r1");
                assert_eq!(agent_id, "a1");
                assert_eq!(resource_revision, 9);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_resources_updated_round_trips() {
        let msg = AgentMessage::ResourcesUpdated {
            agent_id: "a2".to_string(),
            resource_revision: 3,
            roots: vec![RootConfig {
                name: "x".to_string(),
                path: "/x".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::ResourcesUpdated {
                agent_id,
                resource_revision,
                roots,
            } => {
                assert_eq!(agent_id, "a2");
                assert_eq!(resource_revision, 3);
                assert_eq!(roots.len(), 1);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn hub_error_round_trips() {
        let msg = HubMessage::Error {
            message: "bad request".to_string(),
        };
        let back = round_trip_hub(&msg);
        match back {
            HubMessage::Error { message } => assert_eq!(message, "bad request"),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn agent_heartbeat_and_pong_are_tag_only() {
        let hb = AgentMessage::Heartbeat;
        let pong = AgentMessage::Pong;
        let hb_json = serde_json::to_string(&hb).unwrap();
        let pong_json = serde_json::to_string(&pong).unwrap();
        assert_eq!(hb_json, "{\"type\":\"heartbeat\"}");
        assert_eq!(pong_json, "{\"type\":\"pong\"}");
    }

    #[test]
    fn temp_upload_messages_round_trip() {
        let begin = HubMessage::TempUploadBegin {
            req_id: "tu1".into(),
            name: "shot.png".into(),
            total_size: 4096,
        };
        let back = round_trip_hub(&begin);
        match back {
            HubMessage::TempUploadBegin { req_id, name, total_size } => {
                assert_eq!(req_id, "tu1");
                assert_eq!(name, "shot.png");
                assert_eq!(total_size, 4096);
            }
            _ => panic!("wrong variant"),
        }

        let chunk = HubMessage::TempUploadChunk {
            req_id: "tu1".into(),
            offset: 2048,
            data: vec![0xde, 0xad, 0xbe, 0xef],
            done: true,
        };
        let chunk_json = serde_json::to_value(&chunk).unwrap();
        assert_eq!(chunk_json["type"], "temp_upload_chunk");
        assert_eq!(chunk_json["data"], "3q2+7w==");
        match round_trip_hub(&chunk) {
            HubMessage::TempUploadChunk { offset, data, done, .. } => {
                assert_eq!(offset, 2048);
                assert_eq!(data, vec![0xde, 0xad, 0xbe, 0xef]);
                assert!(done);
            }
            _ => panic!("wrong variant"),
        }

        let cleanup = HubMessage::TempCleanupRequest { req_id: "tc1".into() };
        match round_trip_hub(&cleanup) {
            HubMessage::TempCleanupRequest { req_id } => assert_eq!(req_id, "tc1"),
            _ => panic!("wrong variant"),
        }

        let ok = AgentMessage::TempUploadResponse {
            req_id: "tu1".into(),
            name: Some("shot.png".into()),
            size: Some(4096),
            error: None,
        };
        match round_trip_agent(&ok) {
            AgentMessage::TempUploadResponse { name, size, error, .. } => {
                assert_eq!(name.as_deref(), Some("shot.png"));
                assert_eq!(size, Some(4096));
                assert!(error.is_none());
            }
            _ => panic!("wrong variant"),
        }

        let err = AgentMessage::TempUploadResponse {
            req_id: "tu2".into(),
            name: None,
            size: None,
            error: Some("temp_quota_exceeded".into()),
        };
        match round_trip_agent(&err) {
            AgentMessage::TempUploadResponse { error, .. } => {
                assert_eq!(error.as_deref(), Some("temp_quota_exceeded"));
            }
            _ => panic!("wrong variant"),
        }

        let done = AgentMessage::TempCleanupResponse {
            req_id: "tc1".into(),
            removed: 3,
            freed_bytes: 1024,
            error: None,
        };
        match round_trip_agent(&done) {
            AgentMessage::TempCleanupResponse { removed, freed_bytes, error, .. } => {
                assert_eq!(removed, 3);
                assert_eq!(freed_bytes, 1024);
                assert!(error.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn register_with_temp_root_round_trips() {
        let msg = AgentMessage::Register {
            agent_id: Some("stable-uuid".to_string()),
            name: "Lab Server 1".to_string(),
            resource_revision: 0,
            roots: vec![],
            capabilities: Capabilities::default(),
            collections_revision: 0,
            collections: vec![],
            forwards_revision: 0, forwards: vec![],
            temp_root: Some(TempRootInfo {
                name: "agent-temp-copied-file".into(),
                path: "/var/lib/filebox/temp/agent-temp-copied-file".into(),
                max_file_bytes: 20 * 1024 * 1024,
                max_total_bytes: 1024 * 1024 * 1024,
            }),
        };
        let back = round_trip_agent(&msg);
        match back {
            AgentMessage::Register { temp_root, .. } => {
                let t = temp_root.expect("temp root");
                assert_eq!(t.name, "agent-temp-copied-file");
                assert_eq!(t.max_file_bytes, 20 * 1024 * 1024);
                assert_eq!(t.max_total_bytes, 1024 * 1024 * 1024);
            }
            _ => panic!("wrong variant"),
        }

        // Legacy agents omit the field entirely — serde defaults to None.
        let caps = serde_json::to_value(Capabilities::default()).unwrap();
        let mut legacy_json = serde_json::json!({
            "type": "register",
            "agent_id": "stable-uuid",
            "name": "old-agent",
            "resource_revision": 1,
            "roots": [],
            "collections_revision": 0,
            "collections": []
        });
        legacy_json["capabilities"] = caps;
        let legacy: AgentMessage = serde_json::from_value(legacy_json).unwrap();
        match legacy {
            AgentMessage::Register { temp_root, .. } => assert!(temp_root.is_none()),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn ai_agents_messages_round_trip_with_legacy_capability_default() {
        let mut capabilities = Capabilities::default();
        assert!(capabilities.ai_agents.is_none());
        let mut legacy_capabilities = serde_json::to_value(Capabilities::default()).unwrap();
        legacy_capabilities
            .as_object_mut()
            .unwrap()
            .remove("ai_agents");
        let legacy_capabilities: Capabilities =
            serde_json::from_value(legacy_capabilities).unwrap();
        assert!(legacy_capabilities.ai_agents.is_none());
        let legacy_capability: crate::resources::AiAgentsCapability =
            serde_json::from_value(serde_json::json!({
                "available": true,
                "backend": "herdr",
                "version": "1.0",
                "settings": { "enabled": true, "environment_override": null }
            })).unwrap();
        assert!(legacy_capability.backends.is_empty());
        assert!(legacy_capability.settings.backend.is_none());
        assert!(legacy_capability.settings.backend_environment_override.is_none());

        capabilities.ai_agents = Some(crate::resources::AiAgentsCapability {
            available: false,
            backend: Some("herdr".into()),
            version: Some("1.0".into()),
            backends: vec![crate::resources::AiAgentBackendInfo {
                kind: "herdr".into(),
                version: "1.0".into(),
                features: crate::resources::AiAgentFeatures::default(),
            }],
            settings: crate::resources::AiAgentSettings {
                enabled: false,
                environment_override: Some(false),
                backend: Some("herdr".into()),
                backend_environment_override: None,
            },
        });
        let register = AgentMessage::Register {
            agent_id: Some("agent".into()),
            name: "agent".into(),
            resource_revision: 0,
            roots: vec![],
            capabilities,
            collections_revision: 0,
            collections: vec![],
            forwards_revision: 0, forwards: vec![],
            temp_root: None,
        };
        match round_trip_agent(&register) {
            AgentMessage::Register { capabilities, .. } => {
                assert_eq!(
                    capabilities.ai_agents,
                    Some(crate::resources::AiAgentsCapability {
                        available: false,
                        backend: Some("herdr".into()),
                        version: Some("1.0".into()),
                        backends: vec![crate::resources::AiAgentBackendInfo {
                            kind: "herdr".into(),
                            version: "1.0".into(),
                            features: crate::resources::AiAgentFeatures::default(),
                        }],
                        settings: crate::resources::AiAgentSettings {
                            enabled: false,
                            environment_override: Some(false),
                            backend: Some("herdr".into()),
                            backend_environment_override: None,
                        },
                    })
                );
            }
            _ => panic!("wrong variant"),
        }

        let set = HubMessage::AiAgentSettingsSet {
            req_id: "settings-1".into(),
            enabled: true,
            backend: Some("herdr".into()),
        };
        match round_trip_hub(&set) {
            HubMessage::AiAgentSettingsSet { req_id, enabled, backend } => {
                assert_eq!(req_id, "settings-1");
                assert!(enabled);
                assert_eq!(backend.as_deref(), Some("herdr"));
            }
            _ => panic!("wrong variant"),
        }

        let applied = AgentMessage::AiAgentSettingsApplied {
            req_id: "settings-1".into(),
            ai_agents: crate::resources::AiAgentsCapability {
                available: false,
                backend: None,
                version: None,
                backends: Vec::new(),
                settings: crate::resources::AiAgentSettings {
                    enabled: true,
                    environment_override: None,
                    backend: None,
                    backend_environment_override: None,
                },
            },
            error: None,
        };
        match round_trip_agent(&applied) {
            AgentMessage::AiAgentSettingsApplied {
                ai_agents,
                error,
                ..
            } => {
                assert!(ai_agents.settings.enabled);
                assert!(ai_agents.settings.environment_override.is_none());
                assert!(ai_agents.settings.backend.is_none());
                assert!(ai_agents.settings.backend_environment_override.is_none());
                assert!(!ai_agents.available);
                assert!(error.is_none());
            }
            _ => panic!("wrong variant"),
        }
    }
}
