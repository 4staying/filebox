// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), replacing src-tauri/src/commands/session_manager.rs.
// Transport-neutral service for filebox; replaces Tauri command wrappers and app event/dialog handles.

// <FILEBOX_SPECIFIC_CODE>
// Replaces cc-switch src-tauri/src/commands/session_manager.rs entirely. Deleted from that upstream file:
//   - #[tauri::command] attributes, tauri::async_runtime::spawn_blocking wrappers (callers choose tokio runtime)
//   - tauri::ipc::{Channel, InvokeResponseBody, IpcResponse, Response} (replaced by SessionTranscriptChunk callback + DTOs)
//   - tauri::AppHandle, tauri_plugin_dialog, Emitter and 'session-index-status' Tauri event (replaced by status callback + protocol query)
//   - export_session_markdown blocking_save_file dialog and crate::config::write_text_file (returns filename+content for browser download)
//   - reveal_session_path and crate::host_open (desktop-only local reveal has no meaning for a remote browser)
//   - launch_session_terminal, with_resume_proxy, crate::proxy, crate::settings::get_preferred_terminal, crate::commands::terminal_launch
//   - delete_session / delete_sessions command exports (read-only filebox never deletes session transcripts)
//   - session_manager_tests.rs upstream Tauri command tests

use std::path::Path;

use base64::Engine;
use filebox_protocol::session_manager::{
    MAX_TRANSFER_BYTES, PiSessionDiscovery as ProtoPiDiscovery, SessionBlockContent, SessionContentHit, SessionContentSearchResult,
    SessionContentSnippet, SessionIndexStatus, SessionManagerRequest, SessionManagerResponse, SessionManagerSettings,
    SessionManagerSettingsUpdate, SessionMarkdownExportResult, SessionMeta, SessionTextRange, SessionTranscriptChunk,
};
use serde_json::Value;

use crate::session_manager::cache::chunk_ranges;
use crate::session_manager::model::{ContentRef, ImageRef};
use crate::session_manager::providers::pi::PiSessionDiscovery;
use crate::session_manager::{self, content, search};

/// The Agent uses this same target while file reads or forwarding are busy.
/// An individual message can exceed the target to keep the cursor moving.
pub const MIN_TRANSCRIPT_PAGE_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, Default)]
pub struct SessionManagerService;

impl SessionManagerService {
    pub fn new() -> Self { Self }

    /// Bind module storage to the Agent's configured data_dir (defaults to $FILEBOX_AGENT_DATA_DIR or filebox data dir).
    pub fn with_data_dir(data_dir: impl Into<std::path::PathBuf>) -> Self {
        crate::storage::set_global_storage(crate::storage::SessionManagerStorage::new(data_dir));
        Self
    }

    pub fn data_dir(&self) -> std::path::PathBuf {
        crate::storage::global_storage().data_dir().to_path_buf()
    }

    pub fn list_sessions(&self, provider_ids: Option<&[String]>) -> Vec<SessionMeta> {
        let mut sessions: Vec<SessionMeta> = session_manager::scan_sessions()
            .into_iter()
            .map(|m| SessionMeta {
                provider_id: m.provider_id,
                session_id: m.session_id,
                title: m.title,
                summary: m.summary,
                project_dir: m.project_dir,
                created_at: m.created_at,
                last_active_at: m.last_active_at,
                source_path: m.source_path,
                resume_command: m.resume_command,
            })
            .collect();
        if let Some(ids) = provider_ids.filter(|ids| !ids.is_empty()) {
            sessions.retain(|s| ids.iter().any(|id| id == &s.provider_id));
        }
        sessions
    }

    pub async fn list_sessions_async(&self, provider_ids: Option<Vec<String>>) -> Result<Vec<SessionMeta>, String> {
        let svc = self.clone();
        tokio::task::spawn_blocking(move || svc.list_sessions(provider_ids.as_deref()))
            .await
            .map_err(|e| format!("Session scan task failed: {e}"))
    }

    pub fn get_session_messages(&self, provider_id: &str, source_path: &str) -> Result<Vec<Value>, String> {
        let loaded = session_manager::load_transcript(provider_id, source_path)?;
        if loaded.transcript.approx_bytes > MAX_TRANSFER_BYTES {
            return Err("Transcript exceeds 16 MiB. Use paged transcript reading.".into());
        }
        loaded
            .transcript
            .messages
            .iter()
            .map(|m| serde_json::to_value(m).map_err(|e| e.to_string()))
            .collect()
    }

    /// Streams Header -> Messages chunks -> Done through `on_chunk` (transport-neutral replacement for Tauri Channel).
    pub fn stream_session_messages<F>(
        &self,
        provider_id: &str,
        source_path: &str,
        mut on_chunk: F,
    ) -> Result<(), String>
    where
        F: FnMut(SessionTranscriptChunk),
    {
        let loaded = match session_manager::load_transcript(provider_id, source_path) {
            Ok(loaded) => loaded,
            Err(message) => {
                on_chunk(SessionTranscriptChunk::Error { message: message.clone() });
                return Err(message);
            }
        };
        let transcript = loaded.transcript;
        let turns = serde_json::to_value(&transcript.turns).map_err(|e| e.to_string())?;
        on_chunk(SessionTranscriptChunk::Header {
            total: transcript.messages.len(),
            turns,
            cached: loaded.cached,
            parse_ms: loaded.parse_ms,
        });
        for (start, end) in chunk_ranges(&transcript.message_bytes) {
            let messages = transcript.messages[start..end]
                .iter()
                .map(|m| serde_json::to_value(m).map_err(|e| e.to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            on_chunk(SessionTranscriptChunk::Messages { start, messages });
        }
        on_chunk(SessionTranscriptChunk::Done { payload_bytes: transcript.approx_bytes as u64 });
        Ok(())
    }

    pub fn get_session_block_content(
        &self,
        provider_id: &str,
        source_path: &str,
        content_ref: Value,
        offset: Option<u32>,
        limit: Option<u32>,
    ) -> Result<SessionBlockContent, String> {
        let cref: ContentRef = serde_json::from_value(content_ref)
            .map_err(|e| format!("Invalid content reference: {e}"))?;
        let source = content::validate_source(provider_id, source_path)?;
        let full = content::resolve_content_ref(&source, &cref)?;
        let page = content::paginate(&full, offset, limit);
        Ok(SessionBlockContent {
            text: page.text,
            total_len: page.total_len,
            truncated: page.truncated,
            next_offset: page.next_offset,
        })
    }

    pub fn get_session_image(&self, provider_id: &str, source_path: &str, image: Value) -> Result<Vec<u8>, String> {
        let iref: ImageRef = serde_json::from_value(image)
            .map_err(|e| format!("Invalid image reference: {e}"))?;
        let source = content::validate_source(provider_id, source_path)?;
        content::load_image(&source, &iref)
    }

    pub fn search_session_content(
        &self,
        query: &str,
        provider_ids: Option<Vec<String>>,
        limit: Option<usize>,
        request_id: Option<String>,
    ) -> Result<SessionContentSearchResult, String> {
        let req = search::begin_search(request_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()));
        let result = search::search(query, provider_ids, limit.unwrap_or(search::DEFAULT_LIMIT), req)?;
        Ok(SessionContentSearchResult {
            hits: result.hits.into_iter().map(|h| SessionContentHit {
                provider_id: h.provider_id,
                source_path: h.source_path,
                snippets: h.snippets.into_iter().map(|s| SessionContentSnippet {
                    message_index: s.message_index,
                    text: s.text,
                    highlights: s.highlights.into_iter().map(|r| SessionTextRange { start: r.start, end: r.end }).collect(),
                }).collect(),
                match_count: h.match_count,
            }).collect(),
            status: convert_status(result.status),
        })
    }

    pub async fn search_session_content_async(
        &self,
        query: String,
        provider_ids: Option<Vec<String>>,
        limit: Option<usize>,
        request_id: Option<String>,
    ) -> Result<SessionContentSearchResult, String> {
        let svc = self.clone();
        tokio::task::spawn_blocking(move || svc.search_session_content(&query, provider_ids, limit, request_id))
            .await
            .map_err(|e| format!("Session search task failed: {e}"))?
    }

    pub fn cancel_session_content_search(&self, request_id: &str) {
        search::cancel_search(request_id);
    }

    pub fn sync_session_index<F>(&self, enable: Option<bool>, on_status: F) -> Result<SessionIndexStatus, String>
    where
        F: Fn(SessionIndexStatus) + Send + 'static,
    {
        if let Some(enabled) = enable {
            self.update_settings(SessionManagerSettingsUpdate { session_content_search_enabled: Some(enabled) })?;
        }
        Ok(convert_status(search::start_sync(move |st| on_status(convert_status(st)))))
    }

    pub fn session_index_status(&self) -> SessionIndexStatus {
        convert_status(search::status())
    }

    pub fn clear_session_index(&self) -> Result<bool, String> {
        search::clear()?;
        Ok(true)
    }

    pub fn get_settings(&self) -> SessionManagerSettings {
        let stored = crate::storage::global_storage().load_settings();
        SessionManagerSettings { session_content_search_enabled: stored.session_content_search_enabled, index_cleared: false }
    }

    pub fn update_settings(&self, update: SessionManagerSettingsUpdate) -> Result<SessionManagerSettings, String> {
        // A browser may disconnect just after the settings write. Finish
        // disabling and clearing locally before allowing a concurrent enable.
        static CHANGES: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = CHANGES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(enabled) = update.session_content_search_enabled {
            crate::settings::set_session_content_search_enabled(enabled).map_err(|e| e.to_string())?;
            if !enabled {
                search::clear().map_err(|e| format!("Search disabled but the local index could not be cleared: {e}"))?;
            }
            return Ok(SessionManagerSettings { session_content_search_enabled: enabled, index_cleared: !enabled });
        }
        Ok(self.get_settings())
    }

    pub fn get_pi_session_discovery(&self) -> ProtoPiDiscovery {
        match session_manager::providers::pi::session_discovery() {
            PiSessionDiscovery::Available => ProtoPiDiscovery::Available,
            PiSessionDiscovery::RequiresProjectContext { configured_path } => {
                ProtoPiDiscovery::RequiresProjectContext { configured_path }
            }
            PiSessionDiscovery::Unavailable { reason } => ProtoPiDiscovery::Unavailable { reason },
        }
    }

    /// Bounded page of transcript chunks for progressive HTTP/WSS reading.
    /// Each page defaults to ~1 MiB (clamped 32 KiB..=1.5 MiB) and at least one message always
    /// advances the cursor so a single large message never causes an infinite loop.
    pub fn get_session_transcript_page(
        &self,
        provider_id: &str,
        source_path: &str,
        cursor: Option<usize>,
        max_bytes: Option<usize>,
        cancel: Option<&std::sync::atomic::AtomicBool>,
    ) -> Result<filebox_protocol::session_manager::SessionTranscriptPage, String> {
        let loaded = session_manager::load_transcript(provider_id, source_path)?;
        let mut page = build_transcript_page(&loaded.transcript, cursor.unwrap_or(0), max_bytes.unwrap_or(1024 * 1024), loaded.cached, loaded.parse_ms, cancel)?;
        // Match the upstream cache identity. Concurrent cold reads of an
        // unchanged file may create separate Arcs for the same source.
        let modified = loaded.fingerprint.modified.map(|t| match t.duration_since(std::time::UNIX_EPOCH) {
            Ok(d) => d.as_nanos() as i128,
            Err(e) => -(e.duration().as_nanos() as i128),
        });
        page.snapshot = Some(format!("{}:{}", loaded.fingerprint.len,
            modified.map(|ns| ns.to_string()).unwrap_or_default()));
        Ok(page)
    }

    /// Returns a safe filename and Markdown content for browser-side download.
    pub fn export_session_markdown(&self, default_name: &str, content: &str) -> SessionMarkdownExportResult {
        let base = Path::new(default_name)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "session.md".to_string());
        let cleaned: String = base.chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '))
            .collect();
        let stem = cleaned.strip_suffix(".md").unwrap_or(&cleaned).trim();
        let file_name = if stem.is_empty() { "session.md".to_string() } else { format!("{stem}.md") };
        SessionMarkdownExportResult { file_name, content: content.to_string() }
    }

    /// Dispatches one protocol envelope. For real-time streaming transports prefer stream_session_messages()
    /// with a callback (e.g. WSS frames or SSE events); this method buffers chunks for JSON request/response.
    pub fn handle_request(&self, request: SessionManagerRequest) -> SessionManagerResponse {
        use SessionManagerRequest as Req;
        use SessionManagerResponse as Resp;
        match request {
            Req::ListSessions { provider_ids } => Resp::Sessions { sessions: self.list_sessions(provider_ids.as_deref()) },
            Req::GetSessionMessages { provider_id, source_path } => match self.get_session_messages(&provider_id, &source_path) {
                Ok(messages) => Resp::Messages { messages },
                Err(message) => Resp::Error { message },
            },
            Req::StreamSessionMessages { provider_id, source_path } => {
                let mut chunks = Vec::new();
                let _ = self.stream_session_messages(&provider_id, &source_path, |c| chunks.push(c));
                Resp::Transcript { chunks }
            }
            Req::ReadSessionTranscriptPage { provider_id, source_path, cursor, max_bytes } => {
                match self.get_session_transcript_page(&provider_id, &source_path, cursor, max_bytes, None) {
                    Ok(page) => Resp::TranscriptPage { page },
                    Err(message) => Resp::Error { message },
                }
            }
            Req::GetSessionBlockContent { provider_id, source_path, content_ref, offset, limit } => {
                match self.get_session_block_content(&provider_id, &source_path, content_ref, offset, limit) {
                    Ok(content) => Resp::BlockContent { content },
                    Err(message) => Resp::Error { message },
                }
            }
            Req::GetSessionImage { provider_id, source_path, image } => {
                match self.get_session_image(&provider_id, &source_path, image) {
                    Ok(bytes) => Resp::Image { data: base64::engine::general_purpose::STANDARD.encode(bytes) },
                    Err(message) => Resp::Error { message },
                }
            }
            Req::SearchSessionContent { query, provider_ids, limit, request_id } => {
                match self.search_session_content(&query, provider_ids, limit, request_id) {
                    Ok(result) => Resp::SearchResult { result },
                    Err(message) => Resp::Error { message },
                }
            }
            Req::CancelSessionContentSearch { request_id } => {
                self.cancel_session_content_search(&request_id);
                Resp::Ack
            }
            Req::SyncSessionIndex { enable } => match self.sync_session_index(enable, |_| {}) {
                Ok(status) => Resp::IndexStatus { status },
                Err(message) => Resp::Error { message },
            },
            Req::GetSessionIndexStatus => Resp::IndexStatus { status: self.session_index_status() },
            Req::ClearSessionIndex => match self.clear_session_index() {
                Ok(_) => Resp::Ack,
                Err(message) => Resp::Error { message },
            },
            Req::ExportSessionMarkdown { default_name, content } => {
                Resp::MarkdownExport { result: self.export_session_markdown(&default_name, &content) }
            }
            Req::GetSettings => Resp::Settings { settings: self.get_settings() },
            Req::UpdateSettings { settings } => match self.update_settings(settings) {
                Ok(settings) => Resp::Settings { settings },
                Err(message) => Resp::Error { message },
            },
            Req::GetPiSessionDiscovery => Resp::PiSessionDiscovery { discovery: self.get_pi_session_discovery() },
        }
    }
}

fn convert_status(st: search::IndexStatus) -> SessionIndexStatus {
    SessionIndexStatus { running: st.running, processed: st.processed, total: st.total }
}

fn build_transcript_page(
    transcript: &crate::session_manager::cache::Transcript,
    cursor: usize,
    max_bytes: usize,
    cached: bool,
    parse_ms: u64,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<filebox_protocol::session_manager::SessionTranscriptPage, String> {
    use std::sync::atomic::Ordering;
    // Above the upstream cache budget every HTTP page would reparse the
    // entire source. Refuse before publishing a page we cannot continue.
    if transcript.approx_bytes > session_manager::cache::MAX_TOTAL_BYTES {
        return Err("Transcript exceeds the 96 MiB session reader budget. Open the source file directly.".into());
    }
    let total = transcript.messages.len();
    let start = cursor.min(total);
    let budget = max_bytes.clamp(MIN_TRANSCRIPT_PAGE_BYTES, 1536 * 1024);
    let mut chunks = Vec::new();
    if start == 0 {
        let turns = serde_json::to_value(&transcript.turns).map_err(|e| e.to_string())?;
        chunks.push(SessionTranscriptChunk::Header { total, turns, cached, parse_ms });
    }
    let mut acc_bytes = 0usize;
    let mut count = 0usize;
    let mut msgs = Vec::new();
    for i in start..total {
        if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
            return Err("cancelled".to_string());
        }
        let approx = transcript.message_bytes.get(i).copied().unwrap_or(256);
        if count > 0 && (acc_bytes.saturating_add(approx) > budget || count >= 400) {
            break;
        }
        if approx > MAX_TRANSFER_BYTES {
            return Err("Single message exceeds the 16 MiB session transfer limit".into());
        }
        msgs.push(serde_json::to_value(&transcript.messages[i]).map_err(|e| e.to_string())?);
        acc_bytes = acc_bytes.saturating_add(approx);
        count += 1;
    }
    if count > 0 {
        chunks.push(SessionTranscriptChunk::Messages { start, messages: msgs });
    }
    let next_cursor = (start + count).min(total);
    let done = next_cursor >= total;
    if done {
        chunks.push(SessionTranscriptChunk::Done { payload_bytes: transcript.approx_bytes as u64 });
    }
    Ok(filebox_protocol::session_manager::SessionTranscriptPage {
        snapshot: None, chunks, next_cursor, total, done,
    })
}

#[cfg(test)]
mod page_tests {
    use super::*;
    use crate::session_manager::cache::Transcript;
    use std::sync::atomic::AtomicBool;

    fn synthetic(count: usize) -> Transcript {
        let msgs: Vec<crate::session_manager::SessionMessage> = (0..count)
            .map(|i| crate::session_manager::SessionMessage {
                role: "user".to_string(),
                content: "x".repeat(if i == 1 { 300_000 } else { 200 }),
                ts: Some(i as i64),
                id: None,
                turn_id: None,
                injected: false,
                blocks: Vec::new(),
                meta: None,
            })
            .collect();
        Transcript::new(msgs)
    }

    #[test]
    fn pages_advance_cursor_and_emit_header_and_done_once() {
        let t = synthetic(20);
        let first = build_transcript_page(&t, 0, 1024 * 1024, false, 3, None).unwrap();
        assert_eq!(first.total, 20);
        assert!(first.done);
        assert!(matches!(first.chunks.first(), Some(SessionTranscriptChunk::Header { .. })));
        assert!(matches!(first.chunks.last(), Some(SessionTranscriptChunk::Done { .. })));
        assert_eq!(first.next_cursor, 20);

        let tiny_budget_page1 = build_transcript_page(&t, 0, 64 * 1024, true, 1, None).unwrap();
        assert_eq!(tiny_budget_page1.next_cursor, 1);
        let page2 = build_transcript_page(&t, tiny_budget_page1.next_cursor, 64 * 1024, true, 1, None).unwrap();
        assert!(page2.next_cursor > tiny_budget_page1.next_cursor || page2.done);
        assert!(!page2.chunks.iter().any(|c| matches!(c, SessionTranscriptChunk::Header { .. })));
    }

    #[test]
    fn busy_pages_respect_the_agent_budget_for_multiple_messages() {
        let t = synthetic(400);
        // Skip the oversized message. A page must stop before exceeding
        // the busy-link budget when it can already advance the cursor.
        let start = 2;
        let budget = 32 * 1024;
        let page = build_transcript_page(&t, start, budget, true, 0, None).unwrap();
        assert!(page.next_cursor > start && page.next_cursor < t.messages.len());
        let bytes: usize = t.message_bytes[start..page.next_cursor].iter().sum();
        assert!(bytes <= budget);
        assert!(bytes + t.message_bytes[page.next_cursor] > budget);
    }

    #[test]
    fn uncached_oversize_transcript_cannot_start_an_unbounded_reparse_loop() {
        let mut t = synthetic(2);
        t.approx_bytes = session_manager::cache::MAX_TOTAL_BYTES + 1;
        assert!(build_transcript_page(&t, 0, 65536, false, 0, None).unwrap_err().contains("96 MiB"));
    }

    #[test]
    fn refuses_an_oversize_message_before_copying_it_into_json() {
        let mut t = synthetic(1);
        t.message_bytes[0] = MAX_TRANSFER_BYTES + 1;
        assert!(build_transcript_page(&t, 0, 65536, true, 0, None).unwrap_err().contains("exceeds"));
    }

    #[test]
    fn huge_single_message_still_makes_progress_and_cancel_stops() {
        let t = synthetic(4);
        let p1 = build_transcript_page(&t, 0, 64 * 1024, false, 0, None).unwrap();
        assert_eq!(p1.next_cursor, 1, "index 0 (200B) plus index 1? budget check keeps one message");
        let p2 = build_transcript_page(&t, p1.next_cursor, 64 * 1024, false, 0, None).unwrap();
        assert!(p2.next_cursor > p1.next_cursor, "giant message alone in a page must advance cursor");

        let flag = AtomicBool::new(true);
        let err = build_transcript_page(&t, 0, 65536, false, 0, Some(&flag)).unwrap_err();
        assert_eq!(err, "cancelled");
    }
}
// </FILEBOX_SPECIFIC_CODE>
