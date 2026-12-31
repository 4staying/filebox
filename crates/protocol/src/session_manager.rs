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

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionIndexStatus {
    pub running: bool,
    pub processed: usize,
    pub total: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
}
