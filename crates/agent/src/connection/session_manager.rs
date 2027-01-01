// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Agent wiring for session_manager.
// <FILEBOX_SPECIFIC_CODE>
// Only a single-use ticket crosses the main socket. Workers, traffic,
// backpressure and cancellation belong to one dedicated Sessions lane.
use super::*;
use ::session_manager as sm_crate;
use base64::Engine;
use filebox_protocol::{session_manager::{
    SessionManagerRequest as SessionReq, SessionManagerResponse as SessionResp, SessionTurn,
    MAX_REQUEST_BYTES, MAX_TRANSFER_BYTES, MAX_PAGE_LIMIT, TICKET_PREFIX,
}, tunnel};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig};

const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
type Error = Box<dyn std::error::Error + Send + Sync>;

// Keep pages bounded on a busy/slow uplink (512 KiB busy, up to 2 MiB idle); zstd
// compression on the tunnel and Hub -> browser HTTP shrink the wire size further.
fn page_budget(requested: Option<usize>, busy: bool) -> usize {
    let limit = if busy { 512 * 1024 } else { 2 * 1024 * 1024 };
    requested.unwrap_or(limit).min(limit)
}

impl ConnectionSession<'_> {
    pub(super) fn open_session_lane(&mut self, ticket: String) {
        if !ticket.starts_with(TICKET_PREFIX) || !valid_token(&ticket) { return; }
        let Ok(lane) = self.runtime.session_mgr_lanes.clone().try_acquire_owned() else {
            // A missed failure notice can only expire this ticket, never kill the writer.
            let _ = self.session_failures.try_send(AgentMessage::SessionManagerOpenFailed { ticket });
            return;
        };
        let url = format!("{}-data", build_ws_url(&self.runtime.hub_url));
        let agent = self.runtime.stable_agent_id.clone();
        let failures = self.session_failures.clone();
        let service = self.runtime.session_mgr_service.clone();
        let perms = SessionExecPerms {
            workers: self.runtime.session_mgr_workers.clone(),
            scans: self.runtime.session_mgr_scans.clone(),
            memory: self.runtime.session_mgr_memory.clone(),
            control: self.runtime.session_mgr_control.clone(),
        };
        let bandwidth = self.bandwidth.clone();
        self.tasks.spawn(async move {
            let _lane = lane;
            let Ok(mut socket) = connect(&url, &agent, &ticket).await else {
                let failure = AgentMessage::SessionManagerOpenFailed { ticket };
                let _ = failures.try_send(failure);
                return;
            };
            // An interrupted turn discards the socket. Never resume a partial reply.
            while let Ok(Some(Ok(Message::Text(text)))) =
                tokio::time::timeout(Duration::from_secs(180), socket.next()).await
            {
                let Ok(SessionTurn { mut request, foreground_busy }) = serde_json::from_str(&text) else { break; };
                if let SessionReq::ReadSessionTranscriptPage { max_bytes, .. } = &mut request {
                    *max_bytes = Some(page_budget(*max_bytes, foreground_busy || bandwidth.rate().is_some()));
                }
                let result = tokio::select! {
                    biased;
                    _ = socket.next() => break, // browser cancellation / Hub timeout
                    result = execute(service.clone(), request, perms.clone()) => result,
                };
                match result {
                    Ok(bytes) => {
                        if send_reply(&mut socket, &bytes, &bandwidth, foreground_busy).await.is_err() { break; }
                    }
                    Err(message) => {
                        let error: String = message.chars().take(2048).collect();
                        if !send_with_timeout(&mut socket, Message::Text(error.into())).await { break; }
                    }
                }
            }
        });
    }
}

async fn connect(url: &str, agent: &str, ticket: &str)
    -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, Error>
{
    let mut request = url.into_client_request()?;
    request.headers_mut().insert("x-filebox-ticket", ticket.parse()?);
    request.headers_mut().insert("x-filebox-agent", agent.parse()?);
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_REQUEST_BYTES))
        .max_frame_size(Some(MAX_REQUEST_BYTES));
    Ok(tokio::time::timeout(CONNECT_TIMEOUT, connect_async_with_config(request, Some(config), true)).await??.0)
}

// Per-chunk stall deadline. Flow control on a slow Hub never holds a file
// queue slot, a tunnel permit or the main WebSocket writer.
async fn send_reply<W: SinkExt<Message> + Unpin>(
    socket: &mut W, mut bytes: &[u8], bandwidth: &SessionBandwidth, foreground_busy: bool,
) -> Result<(), Error> {
    // Bound the age of the per-turn hint for long attachments. Transcript
    // pages refresh it on every request, even when TCP has buffered MiBs.
    let start = tokio::time::Instant::now();
    while !bytes.is_empty() {
        let rate = bandwidth.rate().or_else(|| {
            (foreground_busy && start.elapsed() < Duration::from_secs(10)).then_some(SessionBandwidth::MIN_RATE)
        });
        let size = tunnel::MAX_DATA_CHUNK;
        let (chunk, rest) = bytes.split_at(size.min(bytes.len()));
        let data = tunnel::encode_data(chunk, true)?;
        if let Some(rate) = rate { bandwidth.pace(data.len(), rate).await; }
        bytes = rest;
        let frame = Message::Binary(data.into());
        if !matches!(tokio::time::timeout(Duration::from_secs(60), socket.send(frame)).await, Ok(Ok(()))) {
            return Err("Session data write stalled".into());
        }
        tokio::task::yield_now().await;
    }
    if !send_with_timeout(socket, Message::Binary(tunnel::encode_eof().into())).await {
        return Err("Session data socket closed".into());
    }
    Ok(())
}

struct CancelOnDrop {
    flag: Arc<AtomicBool>,
    search: Option<(sm_crate::SessionManagerService, String)>,
}

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.flag.store(true, Ordering::Release);
        if let Some((service, id)) = &self.search {
            service.cancel_session_content_search(id);
        }
    }
}

/// Requests served purely from in-memory snapshots/mirror on the Agent. They must never queue
/// behind transcript reads, metadata scans or blocking worker semaphores.
#[derive(Clone)]
struct SessionExecPerms {
    workers: Arc<Semaphore>,
    scans: Arc<Semaphore>,
    memory: Arc<Semaphore>,
    control: Arc<Semaphore>,
}

fn is_memory_only_request(request: &SessionReq) -> bool {
    use SessionReq as R;
    matches!(request,
        R::GetSessionScanStatus | R::ListSessionPage { .. }
        | R::PauseSessionScan | R::ResumeSessionScan | R::CancelSessionScan
        | R::RetrySessionProvider { .. } | R::SkipSessionProvider { .. }
        | R::GetSessionCacheInfo | R::ControlSessionIndex { .. } | R::GetSessionIndexStatus
        | R::CancelSessionContentSearch { .. }
    )
}

fn encode_response(response: SessionResp) -> Result<Vec<u8>, String> {
    let mut bytes = LimitedReply(Vec::new());
    serde_json::to_writer(&mut bytes, &response).map_err(|e| e.to_string())?;
    Ok(bytes.0)
}

fn run_memory_request(service: &sm_crate::SessionManagerService, request: SessionReq) -> Result<SessionResp, String> {
    use SessionReq as R;
    match &request {
        R::ListSessionPage { offset, limit, provider_ids } => {
            if provider_ids.as_ref().is_some_and(|ids| ids.len() > 32 || ids.iter().any(|id| !valid_text(id, 64))) {
                return Err("Invalid provider filter".into());
            }
            if limit.is_some_and(|l| l == 0 || l > MAX_PAGE_LIMIT) || offset.unwrap_or(0) > 10_000_000 {
                return Err("Invalid page bounds".into());
            }
        }
        R::CancelSessionContentSearch { request_id } => {
            if !valid_token(request_id) {
                return Err("Invalid search request id".into());
            }
        }
        R::RetrySessionProvider { provider_id } | R::SkipSessionProvider { provider_id } => {
            if !valid_text(provider_id, 64) { return Err("Invalid provider id".into()); }
        }
        _ => {}
    }
    Ok(service.handle_request(request))
}

async fn execute(
    service: sm_crate::SessionManagerService, mut request: SessionReq,
    perms: SessionExecPerms,
) -> Result<Vec<u8>, String> {
    // Fast path: scan status, pages, pause/resume/cancel/skip/retry/index-control, search cancel.
    // Run on blocking threads with a dedicated bounded permit set (moved into the closure so
    // even a browser disconnect detaching the task cannot accumulate threads beyond 16).
    // Never blocks Tokio lane threads on SQLite/catalog mutexes and never starves behind transcript reads.
    if is_memory_only_request(&request) {
        let permit = perms.memory.clone().acquire_owned().await.map_err(|_| "Session memory workers closed".to_string())?;
        return tokio::task::spawn_blocking(move || {
            let _permit = permit;
            run_memory_request(&service, request).and_then(encode_response)
        }).await.map_err(|_| "Session memory request interrupted".to_string())?;
    }
    // StartSessionScan coordinates in memory and never reads provider directories on the caller.
    // ClearSessionCache touches only Filebox's own local SQLite cache files; run both without
    // consuming heavy transcript worker permits and with bounded blocking threads (4).
    if matches!(request, SessionReq::StartSessionScan { .. } | SessionReq::ClearSessionCache) {
        let svc = service.clone();
        let permit = perms.control.clone().acquire_owned().await.map_err(|_| "Session control workers closed".to_string())?;
        return tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let flag = Arc::new(AtomicBool::new(false));
            run_request(&svc, request, &flag).and_then(encode_response)
        }).await.map_err(|_| "Session control task interrupted".to_string())?;
    }
    let mut cancel = CancelOnDrop { flag: Arc::new(AtomicBool::new(false)), search: None };
    if let SessionReq::SearchSessionContent { request_id, .. } = &mut request {
        if !request_id.as_deref().is_some_and(valid_token) {
            *request_id = Some(uuid::Uuid::new_v4().to_string());
        }
        cancel.search = Some((service.clone(), request_id.clone().unwrap()));
    }
    let scan = if matches!(request, SessionReq::ListSessions { .. }) {
        Some(perms.scans.try_acquire_owned().map_err(|_| "agent_busy: session scan already running")?)
    } else { None };
    let worker = perms.workers.try_acquire_owned().map_err(|_| "agent_busy: session workers busy")?;
    let flag = cancel.flag.clone();
    let result = tokio::task::spawn_blocking(move || {
        // Native calls may outlive the async wrapper across multiple reconnects.
        let _permits = (worker, scan);
        let response = run_request(&service, request, &flag)?;
        if flag.load(Ordering::Acquire) { return Err("cancelled".to_string()); }
        let mut bytes = LimitedReply(Vec::new());
        serde_json::to_writer(&mut bytes, &response).map_err(|e| e.to_string())?;
        Ok(bytes.0)
    }).await.map_err(|_| "Session worker was interrupted. Please retry.")?;
    cancel.search = None;
    result
}

struct LimitedReply(Vec<u8>);
impl std::io::Write for LimitedReply {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > MAX_TRANSFER_BYTES - self.0.len() {
            return Err(std::io::Error::other("Response exceeds the 16 MiB session transfer limit"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

fn valid_text(value: &str, max_len: usize) -> bool {
    !value.trim().is_empty() && value.len() <= max_len && !value.contains('\0')
}

fn valid_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn run_request(
    service: &sm_crate::SessionManagerService,
    request: SessionReq,
    flag: &Arc<AtomicBool>,
) -> Result<SessionResp, String> {
    if flag.load(Ordering::Relaxed) {
        return Err("cancelled".into());
    }

    let response = match request {
        SessionReq::ListSessions { provider_ids } => {
            if provider_ids.as_ref().is_some_and(|ids| ids.len() > 64) {
                return Err("Too many provider filters".into());
            }
            SessionResp::Sessions { sessions: service.list_sessions(provider_ids.as_deref()) }
        }
        SessionReq::GetSessionMessages { provider_id, source_path } => {
            if !valid_text(&provider_id, 64) || !valid_text(&source_path, 8192) {
                return Err("Invalid provider or source path".into());
            }
            let messages = service.get_session_messages(&provider_id, &source_path)?;
            SessionResp::Messages { messages }
        }
        SessionReq::StreamSessionMessages { .. } => {
            // Never buffer an entire large transcript into one WSS frame; clients use paged reads.
            return Err("Use paged transcript reading for streaming".into());
        }
        SessionReq::ReadSessionTranscriptPage { provider_id, source_path, cursor, max_bytes } => {
            if !valid_text(&provider_id, 64) || !valid_text(&source_path, 8192) {
                return Err("Invalid provider or source path".into());
            }
            let page = service.get_session_transcript_page(
                &provider_id, &source_path, cursor, max_bytes, Some(flag.as_ref()),
            )?;
            SessionResp::TranscriptPage { page }
        }
        SessionReq::GetSessionBlockContent { provider_id, source_path, content_ref, offset, limit } => {
            if !valid_text(&provider_id, 64) || !valid_text(&source_path, 8192) {
                return Err("Invalid provider or source path".into());
            }
            let content = service.get_session_block_content(
                &provider_id, &source_path, content_ref, offset, limit,
            )?;
            SessionResp::BlockContent { content }
        }
        SessionReq::GetSessionImage { provider_id, source_path, image } => {
            if !valid_text(&provider_id, 64) || !valid_text(&source_path, 8192) {
                return Err("Invalid provider or source path".into());
            }
            let bytes = service.get_session_image(&provider_id, &source_path, image)?;
            if bytes.len() > MAX_IMAGE_BYTES {
                return Err("Image exceeds the 8 MiB session preview limit".into());
            }
            SessionResp::Image { data: base64::engine::general_purpose::STANDARD.encode(bytes) }
        }
        SessionReq::SearchSessionContent { query, provider_ids, limit, request_id: client_id } => {
            if !valid_text(&query, 512) {
                return Err("Search query must be non-empty and at most 512 bytes".into());
            }
            if provider_ids.as_ref().is_some_and(|ids| ids.len() > 32) {
                return Err("Too many provider filters".into());
            }
            let search_id = client_id.filter(|id| valid_token(id)).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let result = service.search_session_content(&query, provider_ids, limit, Some(search_id))?;
            if flag.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            SessionResp::SearchResult { result }
        }
        SessionReq::CancelSessionContentSearch { request_id: cancel_id } => {
            if valid_token(&cancel_id) {
                service.cancel_session_content_search(&cancel_id);
            }
            SessionResp::Ack
        }
        other => service.handle_request(other),
    };

    Ok(response)
}

#[test]
fn transcript_pages_limit_in_flight_bursts_and_respect_lower_budgets() {
    assert_eq!(page_budget(None, false), 2 * 1024 * 1024);
    assert_eq!(page_budget(None, true), 512 * 1024);
    assert_eq!(page_budget(Some(256 * 1024), true), 256 * 1024);
    assert_eq!(page_budget(Some(4 * 1024 * 1024), true), 512 * 1024);
    assert_eq!(page_budget(Some(128 * 1024), false), 128 * 1024);
}
// </FILEBOX_SPECIFIC_CODE>
