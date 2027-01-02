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
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine;
use filebox_protocol::session_manager::{
    MAX_TRANSFER_BYTES, PiSessionDiscovery as ProtoPiDiscovery, SessionBlockContent, SessionCacheInfo,
    SessionContentHit, SessionContentSearchResult, SessionContentSnippet, SessionIndexControl, SessionIndexStatus,
    SessionManagerRequest, SessionManagerResponse, SessionManagerSettings, SessionManagerSettingsUpdate,
    SessionMarkdownExportResult, SessionMeta, SessionPage, SessionScanSnapshot, SessionTextRange, SessionTranscriptChunk,
};
use serde_json::Value;

use crate::governor::ForegroundProbe;
use crate::scheduler::SessionTaskScheduler;
use crate::session_manager::cache::chunk_ranges;
use crate::session_manager::model::{ContentRef, ImageRef};
use crate::session_manager::providers::pi::PiSessionDiscovery;
use crate::session_manager::{self, content, search};

/// The Agent uses this same target while file reads or forwarding are busy.
/// An individual message can exceed the target to keep the cursor moving.
pub const MIN_TRANSCRIPT_PAGE_BYTES: usize = 32 * 1024;

struct ServiceInner {
    data_dir: std::path::PathBuf,
    scheduler: OnceLock<Arc<SessionTaskScheduler>>,
    /// Latest foreground probe registered by a live connection. Stored without initializing
    /// the scheduler so Agent startup/connection does zero session scheduler work.
    foreground_probe: Mutex<Option<ForegroundProbe>>,
}

pub struct SessionManagerService {
    inner: Arc<ServiceInner>,
}

impl std::fmt::Debug for SessionManagerService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionManagerService").field("data_dir", &self.inner.data_dir).finish()
    }
}

impl Clone for SessionManagerService {
    fn clone(&self) -> Self {
        Self { inner: self.inner.clone() }
    }
}

impl Default for SessionManagerService {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionManagerService {
    pub fn new() -> Self {
        let data_dir = crate::storage::global_storage().data_dir().to_path_buf();
        Self { inner: Arc::new(ServiceInner { data_dir, scheduler: OnceLock::new(), foreground_probe: Mutex::new(None) }) }
    }

    /// Bind module storage to the Agent's configured data_dir (defaults to $FILEBOX_AGENT_DATA_DIR or filebox data dir).
    pub fn with_data_dir(data_dir: impl Into<std::path::PathBuf>) -> Self {
        let data_dir = data_dir.into();
        crate::storage::set_global_storage(crate::storage::SessionManagerStorage::new(data_dir.clone()));
        Self { inner: Arc::new(ServiceInner { data_dir, scheduler: OnceLock::new(), foreground_probe: Mutex::new(None) }) }
    }

    pub fn data_dir(&self) -> std::path::PathBuf {
        self.inner.data_dir.clone()
    }

    /// Lazily initializes scan scheduler on first use. Agent startup does zero session scanning or disk work.
    pub fn scheduler(&self) -> Arc<SessionTaskScheduler> {
        self.inner.scheduler.get_or_init(|| {
            let sched = SessionTaskScheduler::new(self.inner.data_dir.clone());
            if let Some(probe) = self.inner.foreground_probe.lock().ok().and_then(|g| g.clone()) {
                sched.set_foreground_probe(probe);
            }
            sched
        }).clone()
    }

    pub fn set_foreground_probe(&self, probe: ForegroundProbe) {
        if let Ok(mut slot) = self.inner.foreground_probe.lock() {
            *slot = Some(probe.clone());
        }
        if let Some(sched) = self.inner.scheduler.get() {
            sched.set_foreground_probe(probe);
        }
    }

    pub fn start_session_scan(&self, provider_ids: Option<Vec<String>>, force: bool) -> SessionScanSnapshot {
        self.scheduler().start_scan(provider_ids, force)
    }

    pub fn get_session_scan_status(&self) -> SessionScanSnapshot {
        self.scheduler().status_snapshot()
    }

    pub fn list_session_page(&self, offset: Option<usize>, limit: Option<usize>, provider_ids: Option<Vec<String>>) -> SessionPage {
        self.scheduler().list_page(offset, limit, provider_ids)
    }

    pub fn pause_session_scan(&self) -> SessionScanSnapshot { self.scheduler().pause() }
    pub fn resume_session_scan(&self) -> SessionScanSnapshot { self.scheduler().resume() }
    pub fn cancel_session_scan(&self) -> SessionScanSnapshot { self.scheduler().cancel() }

    pub fn retry_session_provider(&self, provider_id: &str) -> SessionScanSnapshot {
        self.scheduler().retry_provider(provider_id)
    }

    pub fn skip_session_provider(&self, provider_id: &str) -> SessionScanSnapshot {
        self.scheduler().skip_provider(provider_id)
    }

    pub fn get_session_cache_info(&self) -> SessionCacheInfo { self.scheduler().cache_info() }

    pub fn clear_session_cache(&self) -> Result<bool, String> {
        self.scheduler().clear_cache().map(|_| true)
    }

    pub fn control_session_index(&self, action: SessionIndexControl) -> SessionIndexStatus {
        let before = search::detailed_status();
        let was_paused = before.state.as_deref() == Some("paused");
        let was_active = before.state.as_deref() == Some("indexing") || before.state.as_deref() == Some("throttled");
        if action == SessionIndexControl::Resume {
            search::control_sync(action);
            if !was_paused && !was_active && search::enabled() {
                let _ = search::start_sync(|_| {});
            }
            return search::detailed_status();
        }
        search::control_sync(action)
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
            status: {
                let mut status = search::detailed_status();
                status.running = result.status.running || status.running;
                status.processed = result.status.processed.max(status.processed);
                status.total = result.status.total.max(status.total);
                status
            },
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
        // <FILEBOX_SPECIFIC_CODE>
        // Passive calls (enable is None) never run FTS sync: opening or
        // revisiting Sessions, refreshing the list or polling index status
        // must not reopen the FTS SQLite database, walk every session
        // revision, clear SYNC_PAUSE, or queue a RERUN on a running sync.
        // Only explicit actions (enable == Some(true), explicit disable, or
        // control_session_index Resume / rebuildIndex) may trigger work.
        if enable != Some(true) {
            if enable == Some(false) {
                self.update_settings(SessionManagerSettingsUpdate { session_content_search_enabled: Some(false) })?;
            }
            return Ok(search::detailed_status());
        }
        // Persist enablement once when it changes; skip redundant writes (and the
        // settings.json write when the user already enabled search in Settings).
        // try_load_settings keeps malformed settings.json an explicit error.
        let current = crate::storage::global_storage()
            .try_load_settings()
            .map_err(|error| error.to_string())?;
        if !current.session_content_search_enabled {
            self.update_settings(SessionManagerSettingsUpdate { session_content_search_enabled: Some(true) })?;
        }
        // Ensure the scheduler registered catalog sources as the FTS sync
        // input so run_sync never falls back to a full-home scan_for_index().
        let _ = self.scheduler();
        let before = search::detailed_status();
        let already_running = before.running
            || matches!(before.state.as_deref(), Some("indexing") | Some("throttled"));
        if !already_running {
            let _ = search::start_sync(move |st| on_status(convert_status(st)));
        }
        Ok(search::detailed_status())
        // </FILEBOX_SPECIFIC_CODE>
    }

    pub fn session_index_status(&self) -> SessionIndexStatus {
        search::detailed_status()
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
    /// Each page defaults to ~1 MiB (clamped 32 KiB..=4 MiB, max 2000 messages) and at least one message always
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
            Req::StartSessionScan { provider_ids, force } => {
                Resp::SessionScan { status: self.start_session_scan(provider_ids, force) }
            }
            Req::GetSessionScanStatus => Resp::SessionScan { status: self.get_session_scan_status() },
            Req::ListSessionPage { offset, limit, provider_ids } => {
                Resp::SessionPage { page: self.list_session_page(offset, limit, provider_ids) }
            }
            Req::PauseSessionScan => Resp::SessionScan { status: self.pause_session_scan() },
            Req::ResumeSessionScan => Resp::SessionScan { status: self.resume_session_scan() },
            Req::CancelSessionScan => Resp::SessionScan { status: self.cancel_session_scan() },
            Req::RetrySessionProvider { provider_id } => {
                Resp::SessionScan { status: self.retry_session_provider(&provider_id) }
            }
            Req::SkipSessionProvider { provider_id } => {
                Resp::SessionScan { status: self.skip_session_provider(&provider_id) }
            }
            Req::GetSessionCacheInfo => Resp::CacheInfo { info: self.get_session_cache_info() },
            Req::ClearSessionCache => match self.clear_session_cache() {
                Ok(_) => Resp::Ack,
                Err(message) => Resp::Error { message },
            },
            Req::ControlSessionIndex { action } => {
                Resp::IndexStatus { status: self.control_session_index(action) }
            }
        }
    }
}

fn convert_status(st: search::IndexStatus) -> SessionIndexStatus {
    SessionIndexStatus { running: st.running, processed: st.processed, total: st.total, ..Default::default() }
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
    let budget = max_bytes.clamp(MIN_TRANSCRIPT_PAGE_BYTES, 4 * 1024 * 1024);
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
        if count > 0 && (acc_bytes.saturating_add(approx) > budget || count >= 2000) {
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
