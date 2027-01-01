// Custom filebox protocol for session management derived from farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070).
// <FILEBOX_SPECIFIC_CODE>
// Filebox-specific wire contract. It replaces Tauri's invoke, Channel, AppHandle, dialog, and event APIs
// with transport-neutral request/response types so Agent (WSS) or Hub (HTTPS/SSE) can carry them.
// File content stays inside the filebox data directory; no session file deletion or terminal launch is defined here.
// </FILEBOX_SPECIFIC_CODE>

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One JSON request per turn on an exclusive /ws/agent-data socket. Replies
/// use tunnel::Data (zstd allowed) followed by Eof, or one short text error.
/// No port, TCP destination, or forwarding stream is involved.
pub const MAX_REQUEST_BYTES: usize = 64 * 1024;
pub const MAX_TRANSFER_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_LANES: usize = 2;
/// Total Sessions data sockets, leaving room for fast in-memory status/control
/// requests even while both heavy read lanes are occupied.
pub const MAX_TOTAL_LANES: usize = 6;
pub const FIRST_PAGE_LIMIT: usize = 50;
pub const DEFAULT_PAGE_LIMIT: usize = 100;
pub const MAX_PAGE_LIMIT: usize = 500;
pub const TICKET_PREFIX: &str = "sm_";

/// Hub-only transport hint. File and web data can still be waiting in TCP queues
/// after the Agent's last successful write. Keep the original JSON shape
/// so either peer may be upgraded first.
#[derive(Serialize, Deserialize)]
pub struct SessionTurn {
    #[serde(default, rename = "foregroundBusy", skip_serializing_if = "std::ops::Not::not")]
    pub foreground_busy: bool,
    #[serde(flatten)]
    pub request: SessionManagerRequest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeta {
    pub provider_id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_active_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_command: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionTextRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContentSnippet {
    pub message_index: usize,
    pub text: String,
    pub highlights: Vec<SessionTextRange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContentHit {
    pub provider_id: String,
    pub source_path: String,
    pub snippets: Vec<SessionContentSnippet>,
    pub match_count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionIndexStatus {
    pub running: bool,
    pub processed: usize,
    pub total: usize,
    /// idle | indexing | throttled | paused | cancelling | cancelled | partial | completed | failed
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub indexed_messages: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_progress_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_remaining_secs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub throttle_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Distinct sessions present in the FTS index (search coverage signal).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub indexed_sources: Option<usize>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionIndexControl {
    #[default]
    Pause,
    Resume,
    Cancel,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionScanState {
    #[default]
    Idle,
    Preparing,
    Discovering,
    Scanning,
    Indexing,
    Throttled,
    WaitingStorage,
    Paused,
    Cancelling,
    Cancelled,
    Partial,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionScanPhase {
    #[default]
    Idle,
    Preparing,
    Discovering,
    Metadata,
    UpdatingCatalog,
    Indexing,
    Verifying,
    Completed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionProviderStatus {
    #[default]
    Waiting,
    Discovering,
    Scanning,
    Completed,
    WaitingStorage,
    Throttled,
    Paused,
    Quarantined,
    Unavailable,
    Failed,
    Skipped,
    Cancelled,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderScanProgress {
    pub provider_id: String,
    pub status: SessionProviderStatus,
    pub discovered: usize,
    pub processed: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_progress_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// In-memory scan progress snapshot. Never carries transcript bodies or tool payloads.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionScanSnapshot {
    pub task_id: String,
    pub generation: u64,
    pub revision: u64,
    pub phase: SessionScanPhase,
    pub state: SessionScanState,
    pub discovered: usize,
    /// Known total once discovery is complete; None during open-ended discovery.
    pub total: Option<usize>,
    pub processed: usize,
    pub indexed: usize,
    pub unchanged: usize,
    pub skipped: usize,
    pub failed: usize,
    pub indexed_messages: u64,
    pub current_provider: Option<String>,
    pub providers: Vec<ProviderScanProgress>,
    pub started_at: Option<i64>,
    pub last_progress_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub estimated_remaining_secs: Option<f64>,
    pub rate_per_sec: Option<f64>,
    pub throttle_reason: Option<String>,
    pub index_bytes: u64,
    pub error: Option<String>,
    /// empty | cached_unverified | verifying | verified | memory_only
    pub cache_state: String,
    pub cache_updated_at: Option<i64>,
    pub parse_version: i64,
    /// Milliseconds without real progress while actively scanning (excludes user pause/throttle).
    pub no_progress_ms: u64,
    /// Number of detached blocking worker threads still stuck in native I/O.
    pub lingering_workers: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub sessions: Vec<SessionMeta>,
    pub next_offset: usize,
    pub total: usize,
    pub has_more: bool,
    pub generation: u64,
    pub revision: u64,
    pub cache_state: String,
    pub cache_updated_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCacheInfo {
    pub catalog_bytes: u64,
    pub index_bytes: u64,
    pub catalog_sessions: usize,
    pub indexed_sources: usize,
    pub last_updated_at: Option<i64>,
    pub catalog_storage: String,
    pub cache_dir: String,
    pub network_filesystem: bool,
    pub storage_warning: Option<String>,
    pub scan_enabled: bool,
    pub fts_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionContentSearchResult {
    pub hits: Vec<SessionContentHit>,
    pub status: SessionIndexStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionBlockContent {
    pub text: String,
    pub total_len: u32,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_offset: Option<u32>,
}

/// Streamed transcript chunks. `turns` and `messages` preserve the upstream JSON serialization
/// (notably `SessionMessage` omitting redundant `content` when `blocks` are present).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum SessionTranscriptChunk {
    Header {
        total: usize,
        turns: Value,
        cached: bool,
        parse_ms: u64,
    },
    Messages {
        start: usize,
        messages: Vec<Value>,
    },
    Done {
        payload_bytes: u64,
    },
    Error {
        message: String,
    },
}

/// Bounded page of transcript chunks for progressive reading without unbounded frames.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTranscriptPage {
    /// Identifies a parsed transcript. A replacement can have the same
    /// message count and offsets as the original.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<String>,
    pub chunks: Vec<SessionTranscriptChunk>,
    pub next_cursor: usize,
    pub total: usize,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PiSessionDiscovery {
    Available,
    RequiresProjectContext { configured_path: String },
    Unavailable { reason: String },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionManagerSettings {
    pub session_content_search_enabled: bool,
    /// Receipt for a disable operation. Older Agents require a separate clear.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub index_cleared: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionManagerSettingsUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_content_search_enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionMarkdownExportResult {
    pub file_name: String,
    pub content: String,
}

/// Single-envelope request for a custom filebox transport (WSS message or HTTP/SSE endpoint).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum SessionManagerRequest {
    ListSessions {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider_ids: Option<Vec<String>>,
    },
    GetSessionMessages {
        provider_id: String,
        source_path: String,
    },
    StreamSessionMessages {
        provider_id: String,
        source_path: String,
    },
    ReadSessionTranscriptPage {
        provider_id: String,
        source_path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_bytes: Option<usize>,
    },

    GetSessionBlockContent {
        provider_id: String,
        source_path: String,
        content_ref: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offset: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
    },
    GetSessionImage {
        provider_id: String,
        source_path: String,
        image: Value,
    },
    SearchSessionContent {
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider_ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
    CancelSessionContentSearch {
        request_id: String,
    },
    SyncSessionIndex {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        enable: Option<bool>,
    },
    GetSessionIndexStatus,
    ClearSessionIndex,
    ExportSessionMarkdown {
        default_name: String,
        content: String,
    },
    GetSettings,
    UpdateSettings {
        settings: SessionManagerSettingsUpdate,
    },
    GetPiSessionDiscovery,
    // Async session discovery & metadata catalog (capability: session_scan_tasks).
    StartSessionScan {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider_ids: Option<Vec<String>>,
        #[serde(default)]
        force: bool,
    },
    GetSessionScanStatus,
    ListSessionPage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offset: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider_ids: Option<Vec<String>>,
    },
    PauseSessionScan,
    ResumeSessionScan,
    CancelSessionScan,
    RetrySessionProvider {
        provider_id: String,
    },
    SkipSessionProvider {
        provider_id: String,
    },
    GetSessionCacheInfo,
    ClearSessionCache,
    ControlSessionIndex {
        action: SessionIndexControl,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum SessionManagerResponse {
    Sessions { sessions: Vec<SessionMeta> },
    Messages { messages: Vec<Value> },
    TranscriptChunk { chunk: Box<SessionTranscriptChunk> },
    Transcript { chunks: Vec<SessionTranscriptChunk> },
    TranscriptPage { page: SessionTranscriptPage },
    BlockContent { content: SessionBlockContent },
    /// Base64-encoded image bytes for JSON transports; binary transports may return raw bytes directly.
    Image { data: String },
    SearchResult { result: SessionContentSearchResult },
    IndexStatus { status: SessionIndexStatus },
    MarkdownExport { result: SessionMarkdownExportResult },
    Settings { settings: SessionManagerSettings },
    PiSessionDiscovery { discovery: PiSessionDiscovery },
    SessionScan { status: SessionScanSnapshot },
    SessionPage { page: SessionPage },
    CacheInfo { info: SessionCacheInfo },
    Ack,
    Error { message: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_pressure_hint_is_optional_and_compatible_in_both_directions() {
        for request in [
            SessionManagerRequest::GetSettings,
            SessionManagerRequest::ReadSessionTranscriptPage {
                provider_id: "codex".into(), source_path: "demo".into(),
                cursor: Some(37), max_bytes: Some(65536),
            },
        ] {
            let plain = serde_json::to_string(&request).unwrap();
            let turn = serde_json::from_str::<SessionTurn>(&plain).unwrap();
            assert!(!turn.foreground_busy);
            assert_eq!(turn.request, request);
            assert_eq!(serde_json::to_string(&turn).unwrap(), plain);
            let hinted = serde_json::to_string(&SessionTurn { foreground_busy: true, ..turn }).unwrap();
            assert!(serde_json::from_str::<SessionTurn>(&hinted).unwrap().foreground_busy);
            assert_eq!(serde_json::from_str::<SessionManagerRequest>(&hinted).unwrap(), request);
        }
    }

    #[test]
    fn wire_fields_and_tags_match_camel_case_frontend_contract() {
        let chunk = SessionTranscriptChunk::Messages {
            start: 3,
            messages: vec![serde_json::json!({"role": "user", "content": "hi"})],
        };
        let value = serde_json::to_value(&chunk).unwrap();
        assert_eq!(value["type"], "messages");
        assert_eq!(value["start"], 3);
        assert_eq!(value["messages"][0]["role"], "user");

        let req: SessionManagerRequest = serde_json::from_str(
            r#"{"type":"get_session_block_content","providerId":"codex","sourcePath":"/s.jsonl","contentRef":{"kind":"file","relPath":"a","pointer":"/x"},"limit":10}"#,
        )
        .unwrap();
        assert!(matches!(req, SessionManagerRequest::GetSessionBlockContent { limit: Some(10), .. }));
    }

    #[test]
    fn scan_task_wire_variants_use_camel_case_fields_and_snake_case_tags() {
        let req = SessionManagerRequest::ListSessionPage {
            offset: Some(50), limit: Some(100), provider_ids: Some(vec!["codex".into()]),
        };
        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["type"], "list_session_page");
        assert_eq!(v["providerIds"][0], "codex");
        let round: SessionManagerRequest = serde_json::from_value(v).unwrap();
        assert_eq!(round, req);

        let mut snap = SessionScanSnapshot::default();
        snap.state = SessionScanState::WaitingStorage;
        snap.phase = SessionScanPhase::Metadata;
        snap.total = None;
        let sv = serde_json::to_value(&snap).unwrap();
        assert_eq!(sv["state"], "waiting_storage");
        assert_eq!(sv["phase"], "metadata");
        assert!(sv["total"].is_null());
        assert!(sv["taskId"].is_string());
    }
}
