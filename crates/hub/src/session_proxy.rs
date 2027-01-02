//! Filebox host adapter for farion1231/cc-switch v4.0.67 (60e977cdca622636e9b0a7400de2b8a85625a070).
//! A registration owns a bounded Sessions pool, independent of file reads,
//! port-forward lanes, main-socket liveness and pending response cleanup.
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};

use async_compression::tokio::write::{GzipEncoder, ZstdEncoder};
use async_compression::Level;
use axum::body::Body;
use axum::extract::{Extension, Path, State, WebSocketUpgrade, ws::{Message, WebSocket}};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use filebox_protocol::message::HubMessage;
use filebox_protocol::session_manager::{SessionManagerRequest, SessionTurn, MAX_LANES, MAX_PAGE_LIMIT, MAX_REQUEST_BYTES, MAX_TOTAL_LANES, MAX_TRANSFER_BYTES, TICKET_PREFIX};
use filebox_protocol::tunnel::{self, Frame};
use tokio::io::AsyncWriteExt;
use tokio::sync::{oneshot, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::agent_registry::AgentSender;
use crate::state::{AppState, AuthenticatedSession};

const MAX_PROVIDER_ID_LEN: usize = 64;
const MAX_SOURCE_PATH_LEN: usize = 8192;
const MAX_QUERY_LEN: usize = 512;
const MAX_PROVIDER_IDS: usize = 32;
const MAX_REQUEST_ID_LEN: usize = 64;

// Browser <-> Hub <-> Agent is a multi-hop remote link (often over WAN/proxy),
// so waits must tolerate reconnects, queueing and cold JSONL parses.
const TIMEOUT_LIST_SESSIONS: Duration = Duration::from_secs(180);
const TIMEOUT_SEARCH: Duration = Duration::from_secs(120);
const TIMEOUT_TRANSCRIPT: Duration = Duration::from_secs(180);
const TIMEOUT_BLOCK_CONTENT: Duration = Duration::from_secs(90);
const TIMEOUT_DEFAULT: Duration = Duration::from_secs(60);
const TIMEOUT_SCAN_MEMORY: Duration = Duration::from_secs(45);

/// Requests answered by the Agent's in-memory scheduler snapshot / catalog
/// mirror (or spawning a task without scanning inline). They use their own
/// bounded lane budget so slow metadata/transcript requests never starve
/// status, cancel or page queries.
/// New async-scan protocol variants only sent to Agents advertising `session_scan_tasks`.
fn requires_scan_tasks(request: &SessionManagerRequest) -> bool {
    use SessionManagerRequest as R;
    matches!(request,
        R::StartSessionScan { .. } | R::GetSessionScanStatus | R::ListSessionPage { .. }
        | R::PauseSessionScan | R::ResumeSessionScan | R::CancelSessionScan
        | R::RetrySessionProvider { .. } | R::SkipSessionProvider { .. }
        | R::GetSessionCacheInfo | R::ClearSessionCache | R::ControlSessionIndex { .. })
}

fn is_fast_request(request: &SessionManagerRequest) -> bool {
    matches!(
        request,
        SessionManagerRequest::GetSessionScanStatus
            | SessionManagerRequest::ListSessionPage { .. }
            | SessionManagerRequest::PauseSessionScan
            | SessionManagerRequest::ResumeSessionScan
            | SessionManagerRequest::CancelSessionScan
            | SessionManagerRequest::RetrySessionProvider { .. }
            | SessionManagerRequest::SkipSessionProvider { .. }
            | SessionManagerRequest::GetSessionCacheInfo
            | SessionManagerRequest::ClearSessionCache
            | SessionManagerRequest::ControlSessionIndex { .. }
            | SessionManagerRequest::StartSessionScan { .. }
            | SessionManagerRequest::GetSessionIndexStatus
            | SessionManagerRequest::CancelSessionContentSearch { .. }
    )
}

/// Validate a session-manager request against the Hub allowlist and field
/// bounds, returning the bounded wait for that request kind.
fn validate_request(request: &SessionManagerRequest) -> Result<Duration, &'static str> {
    match request {
        SessionManagerRequest::ListSessions { provider_ids } => {
            validate_provider_ids(provider_ids.as_deref())?;
            Ok(TIMEOUT_LIST_SESSIONS)
        }
        SessionManagerRequest::GetSessionMessages {
            provider_id,
            source_path,
        } => {
            validate_provider_id(provider_id)?;
            validate_source_path(source_path)?;
            Ok(TIMEOUT_TRANSCRIPT)
        }
        SessionManagerRequest::ReadSessionTranscriptPage {
            provider_id,
            source_path,
            ..
        } => {
            validate_provider_id(provider_id)?;
            validate_source_path(source_path)?;
            Ok(TIMEOUT_TRANSCRIPT)
        }
        SessionManagerRequest::GetSessionBlockContent {
            provider_id,
            source_path,
            ..
        } => {
            validate_provider_id(provider_id)?;
            validate_source_path(source_path)?;
            Ok(TIMEOUT_BLOCK_CONTENT)
        }
        SessionManagerRequest::GetSessionImage {
            provider_id,
            source_path,
            ..
        } => {
            validate_provider_id(provider_id)?;
            validate_source_path(source_path)?;
            Ok(TIMEOUT_BLOCK_CONTENT)
        }
        SessionManagerRequest::SearchSessionContent {
            query,
            provider_ids,
            request_id,
            ..
        } => {
            validate_query(query)?;
            validate_provider_ids(provider_ids.as_deref())?;
            if let Some(request_id) = request_id {
                validate_request_id(request_id)?;
            }
            Ok(TIMEOUT_SEARCH)
        }
        SessionManagerRequest::StartSessionScan { provider_ids, .. } => {
            validate_provider_ids(provider_ids.as_deref())?;
            Ok(TIMEOUT_DEFAULT)
        }
        SessionManagerRequest::ListSessionPage { offset, limit, provider_ids } => {
            if *limit == Some(0) || limit.unwrap_or_default() > MAX_PAGE_LIMIT {
                return Err("limit must be between 1 and 500");
            }
            if offset.unwrap_or(0) > 10_000_000 {
                return Err("offset exceeds 10000000");
            }
            validate_provider_ids(provider_ids.as_deref())?;
            Ok(TIMEOUT_SCAN_MEMORY)
        }
        SessionManagerRequest::RetrySessionProvider { provider_id }
        | SessionManagerRequest::SkipSessionProvider { provider_id } => {
            validate_provider_id(provider_id)?;
            Ok(TIMEOUT_SCAN_MEMORY)
        }
        SessionManagerRequest::GetSessionScanStatus
        | SessionManagerRequest::PauseSessionScan
        | SessionManagerRequest::ResumeSessionScan
        | SessionManagerRequest::CancelSessionScan
        | SessionManagerRequest::GetSessionCacheInfo
        | SessionManagerRequest::ClearSessionCache
        | SessionManagerRequest::ControlSessionIndex { .. } => Ok(TIMEOUT_SCAN_MEMORY),
        SessionManagerRequest::CancelSessionContentSearch { request_id } => {
            validate_request_id(request_id)?;
            Ok(TIMEOUT_DEFAULT)
        }
        SessionManagerRequest::SyncSessionIndex { .. }
        | SessionManagerRequest::GetSessionIndexStatus
        | SessionManagerRequest::ClearSessionIndex
        | SessionManagerRequest::GetSettings
        | SessionManagerRequest::UpdateSettings { .. }
        | SessionManagerRequest::GetPiSessionDiscovery => Ok(TIMEOUT_DEFAULT),
        // A single full-transcript frame can exceed the bounded HTTP body path
        // and freezes the Agent's writer; the UI instead pages transcripts via
        // read_session_transcript_page.
        SessionManagerRequest::StreamSessionMessages { .. } => {
            Err("stream_session_messages is not supported; use read_session_transcript_page")
        }
        // Markdown export is rendered and downloaded entirely in the browser.
        SessionManagerRequest::ExportSessionMarkdown { .. } => {
            Err("export_session_markdown is not supported; export Markdown in the browser")
        }
    }
}

fn validate_provider_id(value: &str) -> Result<(), &'static str> {
    if value.trim().is_empty() {
        return Err("provider_id is required");
    }
    if value.contains('\0') {
        return Err("provider_id must not contain NUL");
    }
    if value.len() > MAX_PROVIDER_ID_LEN {
        return Err("provider_id exceeds 64 characters");
    }
    Ok(())
}

fn validate_source_path(value: &str) -> Result<(), &'static str> {
    if value.trim().is_empty() {
        return Err("source_path is required");
    }
    if value.contains('\0') {
        return Err("source_path must not contain NUL");
    }
    if value.len() > MAX_SOURCE_PATH_LEN {
        return Err("source_path exceeds 8192 characters");
    }
    Ok(())
}

fn validate_provider_ids(ids: Option<&[String]>) -> Result<(), &'static str> {
    let Some(ids) = ids else {
        return Ok(());
    };
    if ids.len() > MAX_PROVIDER_IDS {
        return Err("too many provider_ids (max 32)");
    }
    for id in ids {
        validate_provider_id(id)?;
    }
    Ok(())
}

fn validate_query(value: &str) -> Result<(), &'static str> {
    if value.contains('\0') {
        return Err("query must not contain NUL");
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("query is required");
    }
    if value.len() > MAX_QUERY_LEN {
        return Err("query exceeds 512 characters");
    }
    Ok(())
}

fn validate_request_id(value: &str) -> Result<(), &'static str> {
    if value.trim().is_empty() {
        return Err("request_id is required");
    }
    if value.contains('\0') {
        return Err("request_id must not contain NUL");
    }
    if value.len() > MAX_REQUEST_ID_LEN || !value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return Err("Invalid search request_id");
    }
    Ok(())
}

// Each socket serves one request at a time. A browser abort simply drops
// that socket. A socket returns to the pool only after a complete reply.
type Handoff = oneshot::Sender<oneshot::Sender<WebSocket>>;
pub(crate) struct SessionPool {
    tickets: Mutex<HashMap<String, oneshot::Sender<WebSocket>>>,
    idle: Mutex<Vec<Handoff>>,
    admission: Semaphore,
    lanes: Arc<Semaphore>,
    fast_admission: Semaphore,
    fast_lanes: Arc<Semaphore>,
    closed: CancellationToken,
}

struct Ticket<'a>(&'a SessionPool, String);
impl Drop for Ticket<'_> {
    fn drop(&mut self) { self.0.fail(&self.1); }
}

impl SessionPool {
    pub(crate) fn new() -> Self {
        Self {
            tickets: Mutex::new(HashMap::new()),
            idle: Mutex::new(Vec::new()),
            admission: Semaphore::new(8),
            lanes: Arc::new(Semaphore::new(MAX_LANES)),
            fast_admission: Semaphore::new(24),
            fast_lanes: Arc::new(Semaphore::new(MAX_TOTAL_LANES.saturating_sub(MAX_LANES).max(1))),
            closed: CancellationToken::new(),
        }
    }

    pub(crate) fn close(&self) {
        self.closed.cancel();
        self.tickets.lock().unwrap().clear();
        self.idle.lock().unwrap().clear();
    }

    pub(crate) fn fail(&self, ticket: &str) {
        self.tickets.lock().unwrap().remove(ticket);
    }

    // Called only after matching the Agent against the current registration.
    pub(crate) fn upgrade(&self, ticket: &str, ws: WebSocketUpgrade) -> Response {
        let Some(tx) = self.tickets.lock().unwrap().remove(ticket) else {
            return StatusCode::UNAUTHORIZED.into_response();
        };
        ws.max_message_size(tunnel::MAX_WS_MESSAGE)
            .max_frame_size(tunnel::MAX_WS_MESSAGE)
            .on_upgrade(move |socket| async move { let _ = tx.send(socket); })
    }

    fn park(&self, mut socket: WebSocket) {
        let (tx, rx) = oneshot::channel::<oneshot::Sender<WebSocket>>();
        let closed = self.closed.clone();
        {
            let mut idle = self.idle.lock().unwrap();
            idle.retain(|sender| !sender.is_closed());
            idle.push(tx);
        }
        tokio::spawn(async move {
            tokio::select! {
                biased;
                _ = closed.cancelled() => {}
                _ = socket.recv() => {} // EOF or unsolicited frame
                Ok(reply) = rx => { let _ = reply.send(socket); }
                _ = tokio::time::sleep(Duration::from_secs(120)) => {}
            }
        });
    }

    async fn socket(&self, sender: &AgentSender) -> Result<WebSocket, Response> {
        loop {
            let idle = self.idle.lock().unwrap().pop();
            let Some(idle) = idle else { break; };
            let (tx, rx) = oneshot::channel();
            if idle.send(tx).is_ok() {
                if let Ok(socket) = rx.await { return Ok(socket); }
            }
        }
        let ticket = Ticket(self, format!("{TICKET_PREFIX}{}", Uuid::new_v4()));
        let (tx, rx) = oneshot::channel();
        self.tickets.lock().unwrap().insert(ticket.1.clone(), tx);
        // Leave headroom for Ping, preview requests and forwarding setup.
        if sender.capacity() < sender.max_capacity().min(16)
            || sender.try_send(HubMessage::SessionManagerOpen { ticket: ticket.1.clone() }).is_err()
        {
            return Err(busy());
        }
        match tokio::time::timeout(Duration::from_secs(30), rx).await {
            Ok(Ok(socket)) => Ok(socket),
            _ => Err(unavailable()),
        }
    }
}

fn busy() -> Response {
    error_response(StatusCode::SERVICE_UNAVAILABLE, "agent_busy", "Session browsing is busy. Retry shortly.", true)
}

fn unavailable() -> Response {
    error_response(StatusCode::SERVICE_UNAVAILABLE, "session_unavailable", "Session data connection interrupted. Please retry.", true)
}

fn offline() -> Response {
    error_response(StatusCode::SERVICE_UNAVAILABLE, "backend_offline", "Agent disconnected. Please retry.", true)
}

pub async fn session_manager_handler(
    State(state): State<AppState>,
    Extension(_session): Extension<AuthenticatedSession>,
    Path(agent_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<SessionManagerRequest>,
) -> Response {
    let timeout = match validate_request(&body) {
        Ok(timeout) => timeout,
        Err(message) => return error_response(StatusCode::BAD_REQUEST, "invalid_request", message, false),
    };
    let (pool, sender, generation) = {
        let inner = state.inner.read().await;
        let Some(agent) = inner.agents.get(&agent_id).filter(|a| a.status != crate::agent_registry::AgentStatus::Offline) else {
            return error_response(StatusCode::SERVICE_UNAVAILABLE, "backend_offline",
                &format!("Agent {agent_id} not found or offline"), true);
        };
        // The browser can still be waiting for the reconnect SSE when an
        // old page, retry or queued setting change finally reaches the Hub.
        // Bind the check and the pool lookup to the same registry read.
        if let Some(expected) = headers.get("x-filebox-registration") {
            if expected.as_bytes() != agent.registration_id.to_string().as_bytes() {
                return error_response(StatusCode::CONFLICT, "registration_changed",
                    "Agent reconnected. Refresh Sessions and retry.", true);
            }
        }
        if !agent.capabilities.session_manager {
            return error_response(StatusCode::NOT_IMPLEMENTED, "unsupported",
                "This Agent does not support session browsing; update the Agent.", false);
        }
        if requires_scan_tasks(&body) && !agent.capabilities.session_scan_tasks {
            return error_response(StatusCode::NOT_IMPLEMENTED, "unsupported",
                "This Agent does not support session scan tasks; update the Agent.", false);
        }
        (agent.session_pool.clone(), agent.sender.clone(), agent.connection_id)
    };
    let fast = is_fast_request(&body);
    let Ok(_admission) = (if fast { pool.fast_admission.try_acquire() } else { pool.admission.try_acquire() }) else { return busy(); };
    // Consult the bounded registry only on Sessions requests. A contended
    // registry means yield, never wait for a file read or its response.
    let foreground_busy = state.activity.recent_download(&agent_id) || state.pending_binary_chunks.try_lock().map_or(true, |pending| {
        pending.values().any(|p| p.connection_id == generation && p.agent_id == agent_id)
    });
    let request = match serde_json::to_string(&SessionTurn { foreground_busy, request: body }) {
        Ok(json) if json.len() <= MAX_REQUEST_BYTES => json,
        _ => return error_response(StatusCode::BAD_REQUEST, "invalid_request", "Session request exceeds 64 KiB", false),
    };
    let accept_encoding = headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let closed = pool.closed.clone();
    tokio::select! {
        biased;
        _ = closed.cancelled() => offline(),
        response = relay(&pool, &sender, request, timeout, fast, &accept_encoding) => response,
    }
}

fn request_timeout() -> Response {
    error_response(StatusCode::GATEWAY_TIMEOUT, "request_timeout", "Session request timed out. Please retry.", true)
}

// Pre-header worst-case budget = lane_wait (15s fast / 45s heavy) + socket connect
// (30s) + send (20s) + overall collect budget (`timeout`). Heavy transcript/list
// (180s collect) caps at 275s < browser heavy headerTimeoutMs (300s); fast default
// (60s collect) caps at 125s < browser fast headerTimeoutMs (150s). An overall
// collect deadline (not per-frame) guarantees the budget cannot be stretched.
async fn relay(pool: &Arc<SessionPool>, sender: &AgentSender, request: String, timeout: Duration, fast: bool, accept_encoding: &str) -> Response {
    let lanes = if fast { pool.fast_lanes.clone() } else { pool.lanes.clone() };
    let lane_wait = if fast { Duration::from_secs(15) } else { Duration::from_secs(45) };
    let Ok(Ok(permit)) = tokio::time::timeout(lane_wait, lanes.acquire_owned()).await else {
        return busy();
    };
    let permit = permit;
    let mut socket = match tokio::time::timeout(Duration::from_secs(30), pool.socket(sender)).await {
        Ok(Ok(socket)) => socket,
        Ok(Err(response)) => return response,
        Err(_) => return unavailable(),
    };
    if !matches!(tokio::time::timeout(Duration::from_secs(20), socket.send(Message::Text(request.into()))).await, Ok(Ok(()))) {
        return unavailable();
    }
    // Collect the complete reply before responding. Returning HTTP 200 and then
    // failing mid-stream used to hand truncated JSON to the browser and poison
    // its cache. Only park a socket after a clean EOF frame.
    let collect = async {
        let mut buf: Vec<u8> = Vec::new();
        loop {
            if pool.closed.is_cancelled() { return Err(offline()); }
            let received = tokio::select! {
                _ = pool.closed.cancelled() => return Err(offline()),
                next = socket.recv() => next,
            };
            let frame = match received {
                Some(Ok(Message::Binary(data))) => data,
                Some(Ok(Message::Text(error))) if buf.is_empty() => {
                    pool.park(socket);
                    return Err(agent_error_response(&error));
                }
                Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => continue,
                _ => return Err(unavailable()),
            };
            match tunnel::decode_frame(&frame, true) {
                Ok((Frame::Data, bytes)) if !bytes.is_empty() && buf.len().saturating_add(bytes.len()) <= MAX_TRANSFER_BYTES => {
                    buf.extend_from_slice(&bytes);
                }
                Ok((Frame::Eof, _)) if !buf.is_empty() => break,
                _ => return Err(unavailable()),
            }
        }
        if std::str::from_utf8(&buf).is_err() { return Err(unavailable()); }
        pool.park(socket);
        Ok(buf)
    };
    let raw = match tokio::time::timeout(timeout, collect).await {
        Ok(Ok(buf)) => buf,
        Ok(Err(response)) => return response,
        Err(_) => return request_timeout(),
    };
    // Release the lane permit before compressing so compression never holds a lane.
    drop(permit);
    json_bytes_response(raw, accept_encoding).await
}

async fn json_bytes_response(raw: Vec<u8>, accept_encoding: &str) -> Response {
    // Compress whole JSON documents on the Hub -> browser hop (Agent -> Hub
    // tunnel chunks are already compressed, then decompressed by the Hub).
    // Only advertise an encoding the client explicitly accepted.
    let wants_zstd = accepts_encoding(accept_encoding, "zstd");
    let wants_gzip = accepts_encoding(accept_encoding, "gzip");
    if raw.len() >= 1024 && (wants_zstd || wants_gzip) {
        let encoding = if wants_zstd { "zstd" } else { "gzip" };
        // Compression is CPU-bound: run it on the blocking pool, off async workers.
        // Return `raw` with the result so the uncompressed fallback needs no copy.
        let compressed = tokio::task::spawn_blocking(move || {
            let result = tokio::runtime::Handle::current().block_on(async {
                if wants_zstd {
                    compress_zstd(&raw).await
                } else {
                    compress_gzip(&raw).await
                }
            });
            (raw, result)
        })
        .await;
        if let Ok((raw_back, result)) = compressed {
            if let Ok(encoded) = result {
                if encoded.len() < raw_back.len() {
                    return (
                        [
                            (header::CONTENT_TYPE, "application/json"),
                            (header::CACHE_CONTROL, "no-store"),
                            (header::CONTENT_ENCODING, encoding),
                            (header::VARY, "Accept-Encoding"),
                        ],
                        Body::from(encoded),
                    )
                        .into_response();
                }
            }
            return (
                [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")],
                Body::from(raw_back),
            )
                .into_response();
        }
        // spawn_blocking only fails on panic/shutdown; compression ran on its own copy.
        return unavailable();
    }
    (
        [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")],
        Body::from(raw),
    )
        .into_response()
}

fn accepts_encoding(header: &str, name: &str) -> bool {
    let mut exact: Option<bool> = None;
    let mut wildcard: Option<bool> = None;
    for part in header.split(',') {
        let mut pieces = part.trim().split(';');
        let token = pieces.next().unwrap_or("").trim();
        let q_zero = pieces.any(|param| {
            let param = param.trim();
            param.starts_with("q=") && param[2..].trim().parse::<f32>().is_ok_and(|q| q <= 0.0)
        });
        if token == name {
            exact = Some(!q_zero);
        } else if token == "*" {
            wildcard = Some(!q_zero);
        }
    }
    if let Some(allowed) = exact {
        return allowed;
    }
    // Never opt generic `*` clients into zstd; only return zstd when explicitly advertised.
    name != "zstd" && wildcard == Some(true)
}

async fn compress_zstd(raw: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut encoder = ZstdEncoder::with_quality(Vec::with_capacity(raw.len() / 4), Level::Precise(3));
    encoder.write_all(raw).await?;
    encoder.shutdown().await?;
    Ok(encoder.into_inner())
}

async fn compress_gzip(raw: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut encoder = GzipEncoder::with_quality(Vec::with_capacity(raw.len() / 4), Level::Precise(1));
    encoder.write_all(raw).await?;
    encoder.shutdown().await?;
    Ok(encoder.into_inner())
}

fn agent_error_response(err: &str) -> Response {
    if err.starts_with("agent_busy") {
        error_response(StatusCode::CONFLICT, "agent_busy", err, true)
    } else if err == "cancelled" {
        error_response(
            StatusCode::CONFLICT,
            "request_cancelled",
            "Request was cancelled.",
            false,
        )
    } else if err.starts_with("Invalid ")
        || err.starts_with("Too many ")
        || err.starts_with("Search query must be")
        || err.starts_with("Transcript exceeds")
        || err.starts_with("Single message exceeds")
        || err.starts_with("Image exceeds")
        || err.starts_with("Content exceeds")
        || err.starts_with("Response exceeds")
    {
        error_response(StatusCode::BAD_REQUEST, "invalid_request", err, false)
    } else {
        error_response(StatusCode::BAD_GATEWAY, "session_error", err, true)
    }
}

fn error_response(status: StatusCode, error: &str, message: &str, retryable: bool) -> Response {
    (
        status,
        Json(serde_json::json!({
            "error": error,
            "message": message,
            "retryable": retryable,
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_registry::AgentStatus;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as ClientMessage};
    use futures_util::{SinkExt, StreamExt};
    use filebox_protocol::resources::Capabilities;
    use filebox_protocol::session_manager::SessionManagerResponse;
    use std::sync::Arc;
    use tokio::sync::{mpsc, Notify};

    fn test_config() -> crate::config::HubConfig {
        crate::config::HubConfig {
            listen_addr: "127.0.0.1:0".parse().unwrap(),
            agent_token_hash: "fake-hash".to_string(),
            users: vec![],
            ssh_hosts: vec![],
        }
    }

    fn test_session() -> Extension<AuthenticatedSession> {
        Extension(AuthenticatedSession {
            id: "test-session".to_string(),
            principal_id: "test-principal".to_string(),
        })
    }

    async fn body_json(response: Response) -> (StatusCode, serde_json::Value) {
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
        (status, value)
    }

    async fn call(
        state: AppState,
        agent_id: &str,
        request: SessionManagerRequest,
    ) -> Response {
        session_manager_handler(
            State(state),
            test_session(),
            Path(agent_id.to_string()),
            HeaderMap::new(),
            Json(request),
        )
        .await
    }

    async fn register_agent(
        state: &AppState,
        agent_id: &str,
        tx: mpsc::Sender<HubMessage>,
        session_manager: bool,
    ) {
        let mut caps = Capabilities::default();
        caps.session_manager = session_manager;
        let mut inner = state.inner.write().await;
        inner.agents.register(
            agent_id.to_string(),
            "MockSession".to_string(),
            tx,
            Arc::new(Notify::new()),
            0,
            vec![],
            0,
            vec![],
            caps,
            None,
        );
    }

    async fn serve(state: AppState) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/ws/agent-data", listener.local_addr().unwrap());
        let router = axum::Router::new()
            .route("/ws/agent-data", axum::routing::get(crate::fwd::data_socket)).with_state(state);
        (url, tokio::spawn(async move { axum::serve(listener, router).await.unwrap(); }))
    }

    fn upgrade_request(url: &str, ticket: &str) -> axum::http::Request<()> {
        let mut req = url.into_client_request().unwrap();
        req.headers_mut().insert("x-filebox-ticket", ticket.parse().unwrap());
        req.headers_mut().insert("x-filebox-agent", "a1".parse().unwrap());
        req
    }

    fn spawn_mock_agent(
        state: AppState,
        response: SessionManagerResponse,
    ) -> (mpsc::Sender<HubMessage>, tokio::task::JoinHandle<()>) {
        let (tx, mut rx) = mpsc::channel::<HubMessage>(8);
        let handle = tokio::spawn(async move {
            let (url, server) = serve(state).await;
            let Some(HubMessage::SessionManagerOpen { ticket }) = rx.recv().await else { panic!("expected ticket"); };
            let (mut ws, _) = tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.unwrap();
            assert!(tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.is_err());
            assert!(matches!(ws.next().await, Some(Ok(ClientMessage::Text(_)))));
            for chunk in serde_json::to_vec(&response).unwrap().chunks(tunnel::MAX_DATA_CHUNK) {
                ws.send(ClientMessage::Binary(tunnel::encode_data(chunk, true).unwrap().into())).await.unwrap();
            }
            ws.send(ClientMessage::Binary(tunnel::encode_eof().into())).await.unwrap();
            server.abort();
        });
        (tx, handle)
    }

    #[tokio::test]
    async fn stale_browser_turns_cannot_reach_the_replacement_registration() {
        let state = AppState::new(&test_config(), true);
        register_agent(&state, "a1", mpsc::channel(8).0, true).await;
        let old = state.inner.read().await.agents.get("a1").unwrap().registration_id;
        let (tx, mut rx) = mpsc::channel(8);
        register_agent(&state, "a1", tx, true).await;
        let mut headers = HeaderMap::new();
        headers.insert("x-filebox-registration", old.to_string().parse().unwrap());
        for request in [SessionManagerRequest::GetSettings, SessionManagerRequest::ClearSessionIndex] {
            let response = session_manager_handler(State(state.clone()), test_session(),
                Path("a1".into()), headers.clone(), Json(request)).await;
            let (status, body) = body_json(response).await;
            assert_eq!(status, StatusCode::CONFLICT);
            assert_eq!(body["error"], "registration_changed");
        }
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn file_pressure_is_scoped_to_the_current_registration() {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel(8);
        register_agent(&state, "a1", tx, true).await;
        let generation = state.inner.read().await.agents.get("a1").unwrap().connection_id;
        let (url, server) = serve(state.clone()).await;
        for (agent, connection_id, expected) in [
            ("a2", generation, false), ("a1", generation + 1, false), ("a1", generation, true),
        ] {
            state.pending_binary_chunks.lock().unwrap().insert("file".into(), crate::state::PendingBinaryChunk {
                tx: mpsc::channel(1).0, agent_id: agent.into(), connection_id,
            });
            let request = tokio::spawn(call(state.clone(), "a1", SessionManagerRequest::GetSettings));
            let Some(HubMessage::SessionManagerOpen { ticket }) = rx.recv().await else { panic!() };
            let (mut ws, _) = tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.unwrap();
            let Some(Ok(ClientMessage::Text(text))) = ws.next().await else { panic!() };
            assert_eq!(serde_json::from_str::<SessionTurn>(&text).unwrap().foreground_busy, expected);
            drop(ws);
            assert_eq!(request.await.unwrap().status(), StatusCode::SERVICE_UNAVAILABLE);
        }
        server.abort();
    }

    #[tokio::test]
    async fn stalled_session_does_not_occupy_file_waiters_and_replacement_interrupts_it() {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel(32);
        register_agent(&state, "a1", tx.clone(), true).await;
        let (url, server) = serve(state.clone()).await;
        let request = tokio::spawn(call(state.clone(), "a1", SessionManagerRequest::GetSettings));
        let Some(HubMessage::SessionManagerOpen { ticket }) = rx.recv().await else { panic!() };
        let (mut ws, _) = tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.unwrap();
        assert!(matches!(ws.next().await, Some(Ok(ClientMessage::Text(_)))));
        // No reply on the data socket. The main socket is still available.
        {
            let inner = state.inner.read().await;
            assert!(inner.pending_responses.read().await.is_empty());
            assert!(inner.agents.send_to_agent("a1", HubMessage::Ping));
            assert!(inner.agents.send_to_agent("a1", HubMessage::TunnelMuxOpen {
                ticket: "forward".into(), compression: true, mirror: None,
            }));
        }
        assert!(matches!(rx.recv().await, Some(HubMessage::Ping)));
        assert!(matches!(rx.recv().await, Some(HubMessage::TunnelMuxOpen { .. })));
        let (new_tx, mut new_rx) = mpsc::channel(32);
        register_agent(&state, "a1", new_tx, true).await;
        let resp = tokio::time::timeout(Duration::from_secs(2), request).await.unwrap().unwrap();
        assert_eq!(body_json(resp).await.1["error"], "backend_offline");
        assert!(new_rx.try_recv().is_err());
        assert!(rx.try_recv().is_err());
        server.abort();
    }

    #[tokio::test]
    async fn reuses_only_finished_lanes_and_aborting_http_does_not_send_main_cancel() {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel(32);
        register_agent(&state, "a1", tx, true).await;
        let (url, server) = serve(state.clone()).await;
        let first = tokio::spawn(call(state.clone(), "a1", SessionManagerRequest::GetSettings));
        let Some(HubMessage::SessionManagerOpen { ticket }) = rx.recv().await else { panic!() };
        let (mut ws, _) = tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.unwrap();
        assert!(matches!(ws.next().await, Some(Ok(ClientMessage::Text(_)))));
        let data = serde_json::to_vec(&SessionManagerResponse::Image { data: "A".repeat(180_000) }).unwrap();
        for part in data.chunks(tunnel::MAX_DATA_CHUNK) {
            ws.send(ClientMessage::Binary(tunnel::encode_data(part, true).unwrap().into())).await.unwrap();
        }
        ws.send(ClientMessage::Binary(tunnel::encode_eof().into())).await.unwrap();
        let bytes = axum::body::to_bytes(first.await.unwrap().into_body(), MAX_TRANSFER_BYTES).await.unwrap();
        assert_eq!(bytes.as_ref(), data);
        let next = tokio::spawn(call(state.clone(), "a1", SessionManagerRequest::GetSettings));
        assert!(matches!(tokio::time::timeout(Duration::from_secs(2), ws.next()).await.unwrap(), Some(Ok(ClientMessage::Text(_)))));
        next.abort();
        assert!(next.await.unwrap_err().is_cancelled());
        assert!(rx.try_recv().is_err());
        let inner = state.inner.read().await;
        assert_eq!(inner.agents.get("a1").unwrap().session_pool.lanes.available_permits(), MAX_LANES);
        server.abort();
    }

    #[tokio::test]
    async fn saturated_main_queue_rejects_session_without_enqueuing_or_aborting() {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel(1);
        tx.try_send(HubMessage::Ping).unwrap();
        register_agent(&state, "a1", tx, true).await;
        let response = call(state.clone(), "a1", SessionManagerRequest::GetSettings).await;
        assert_eq!(body_json(response).await.1["error"], "agent_busy");
        assert!(matches!(rx.recv().await, Some(HubMessage::Ping)));
        assert!(rx.try_recv().is_err());
        let inner = state.inner.read().await;
        let agent = inner.agents.get("a1").unwrap();
        assert!(agent.session_pool.tickets.lock().unwrap().is_empty());
        assert!(!agent.session_pool.closed.is_cancelled());
    }

    #[tokio::test]
    async fn rejects_stream_and_export_requests() {
        let state = AppState::new(&test_config(), true);
        let (tx, _rx) = mpsc::channel(8);
        register_agent(&state, "a1", tx, true).await;

        let (status, v) = body_json(
            call(
                state.clone(),
                "a1",
                SessionManagerRequest::StreamSessionMessages {
                    provider_id: "codex".into(),
                    source_path: "/tmp/session.jsonl".into(),
                },
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(v["error"], "invalid_request");
        assert_eq!(v["retryable"], false);

        let (status, v) = body_json(
            call(
                state,
                "a1",
                SessionManagerRequest::ExportSessionMarkdown {
                    default_name: "session.md".into(),
                    content: "# hi".into(),
                },
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(v["error"], "invalid_request");
        assert_eq!(v["retryable"], false);
    }

    #[tokio::test]
    async fn rejects_nul_and_overlong_fields() {
        let state = AppState::new(&test_config(), true);
        let (tx, _rx) = mpsc::channel(8);
        register_agent(&state, "a1", tx, true).await;

        let invalid = vec![
            SessionManagerRequest::GetSessionMessages {
                provider_id: "co\0dex".into(),
                source_path: "/tmp/s.jsonl".into(),
            },
            SessionManagerRequest::GetSessionMessages {
                provider_id: "codex".into(),
                source_path: "/tmp/\0s.jsonl".into(),
            },
            SessionManagerRequest::GetSessionMessages {
                provider_id: "p".repeat(MAX_PROVIDER_ID_LEN + 1),
                source_path: "/tmp/s.jsonl".into(),
            },
            SessionManagerRequest::GetSessionMessages {
                provider_id: "codex".into(),
                source_path: format!("/tmp/{}.jsonl", "x".repeat(MAX_SOURCE_PATH_LEN)),
            },
            SessionManagerRequest::SearchSessionContent {
                query: "   ".into(),
                provider_ids: None,
                limit: None,
                request_id: None,
            },
            SessionManagerRequest::SearchSessionContent {
                query: "q".repeat(MAX_QUERY_LEN + 1),
                provider_ids: None,
                limit: None,
                request_id: None,
            },
            SessionManagerRequest::ListSessions {
                provider_ids: Some(vec!["codex".to_string(); MAX_PROVIDER_IDS + 1]),
            },
        ];
        for request in invalid {
            let (status, v) = body_json(call(state.clone(), "a1", request).await).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(v["error"], "invalid_request");
            assert_eq!(v["retryable"], false);
        }
    }

    #[tokio::test]
    async fn missing_agent_returns_backend_offline() {
        let state = AppState::new(&test_config(), true);
        let (status, v) = body_json(
            call(
                state,
                "missing-agent",
                SessionManagerRequest::ListSessions { provider_ids: None },
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(v["error"], "backend_offline");
        assert_eq!(v["retryable"], true);
        assert!(v["message"].as_str().is_some_and(|m| m.contains("missing-agent")));
    }

    #[test]
    fn scan_request_bounds_are_enforced() {
        assert!(validate_request(&SessionManagerRequest::ListSessionPage {
            offset: Some(0), limit: Some(500), provider_ids: None,
        }).is_ok());
        assert!(validate_request(&SessionManagerRequest::ListSessionPage {
            offset: None, limit: Some(501), provider_ids: None,
        }).is_err());
        assert!(validate_request(&SessionManagerRequest::RetrySessionProvider {
            provider_id: "x".repeat(65),
        }).is_err());
        assert!(validate_request(&SessionManagerRequest::StartSessionScan {
            provider_ids: Some(vec!["a".to_string(); 33]), force: false,
        }).is_err());
        assert_eq!(
            validate_request(&SessionManagerRequest::GetSessionScanStatus).unwrap(),
            TIMEOUT_SCAN_MEMORY
        );
        assert!(is_fast_request(&SessionManagerRequest::CancelSessionScan));
        assert!(!is_fast_request(&SessionManagerRequest::ListSessions { provider_ids: None }));
    }

    #[tokio::test]
    async fn scan_memory_requests_bypass_saturated_heavy_lanes() {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel::<HubMessage>(8);
        register_agent(&state, "a1", tx, true).await;
        // <FILEBOX_SPECIFIC_CODE>
        state.inner.write().await.agents.get_mut("a1").unwrap().capabilities.session_scan_tasks = true;
        // </FILEBOX_SPECIFIC_CODE>
        let (url, server) = serve(state.clone()).await;
        let mock = tokio::spawn(async move {
            let mut tasks = Vec::new();
            for _ in 0..3 {
                let Some(HubMessage::SessionManagerOpen { ticket }) = rx.recv().await else { break; };
                let url = url.clone();
                tasks.push(tokio::spawn(async move {
                    let (mut ws, _) = tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.unwrap();
                    let payload = serde_json::to_vec(&SessionManagerResponse::SessionScan {
                        status: Default::default(),
                    }).unwrap();
                    while matches!(ws.next().await, Some(Ok(ClientMessage::Text(_)))) {
                        ws.send(ClientMessage::Binary(tunnel::encode_data(&payload, true).unwrap().into())).await.unwrap();
                        ws.send(ClientMessage::Binary(tunnel::encode_eof().into())).await.unwrap();
                    }
                }));
            }
            for task in tasks { let _ = task.await; }
        });
        let pool = state.inner.read().await.agents.get("a1").unwrap().session_pool.clone();
        let heavy_lanes = pool.lanes.clone().acquire_many_owned(MAX_LANES as u32).await.unwrap();
        let heavy_admission = pool.admission.try_acquire_many(8).unwrap();

        for request in [
            SessionManagerRequest::GetSessionScanStatus,
            SessionManagerRequest::CancelSessionScan,
            SessionManagerRequest::ListSessionPage { offset: None, limit: Some(50), provider_ids: None },
        ] {
            let (status, v) = body_json(call(state.clone(), "a1", request).await).await;
            assert_eq!(status, StatusCode::OK, "{v}");
            assert_eq!(v["type"], "session_scan");
        }
        assert_eq!(pool.lanes.available_permits(), 0);
        drop(heavy_admission);
        drop(heavy_lanes);
        mock.abort();
        server.abort();
    }

    #[tokio::test]
    async fn offline_and_unsupported_agents_are_rejected() {
        let state = AppState::new(&test_config(), true);
        let (tx, _rx) = mpsc::channel(8);
        register_agent(&state, "no-cap", tx, false).await;
        let (status, v) = body_json(
            call(
                state.clone(),
                "no-cap",
                SessionManagerRequest::ListSessions { provider_ids: None },
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
        assert_eq!(v["error"], "unsupported");
        assert_eq!(
            v["message"],
            "This Agent does not support session browsing; update the Agent."
        );
        assert_eq!(v["retryable"], false);

        let (tx, _rx2) = mpsc::channel(8);
        register_agent(&state, "offline", tx, true).await;
        {
            let mut inner = state.inner.write().await;
            inner.agents.get_mut("offline").unwrap().status = AgentStatus::Offline;
        }
        let (status, v) = body_json(
            call(
                state,
                "offline",
                SessionManagerRequest::ListSessions { provider_ids: None },
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(v["error"], "backend_offline");
        assert_eq!(v["retryable"], true);
    }

    #[tokio::test]
    async fn forwards_request_and_returns_domain_response() {
        let state = AppState::new(&test_config(), true);
        let (tx, handle) = spawn_mock_agent(state.clone(), SessionManagerResponse::Ack);
        register_agent(&state, "a1", tx, true).await;
        let (status, v) = body_json(
            call(
                state,
                "a1",
                SessionManagerRequest::ListSessions { provider_ids: None },
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["type"], "ack");
        handle.await.unwrap();
    }

    #[tokio::test]
    async fn domain_error_response_is_http_200() {
        let state = AppState::new(&test_config(), true);
        let (tx, handle) = spawn_mock_agent(
            state.clone(),
            SessionManagerResponse::Error {
                message: "Session file not found".into(),
            },
        );
        register_agent(&state, "a1", tx, true).await;
        let (status, v) = body_json(
            call(
                state,
                "a1",
                SessionManagerRequest::GetSettings,
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["type"], "error");
        assert_eq!(v["message"], "Session file not found");
        handle.await.unwrap();
    }

    #[tokio::test]
    async fn maps_agent_errors() {
        let cases = [
            ("agent_busy: another request is running", StatusCode::CONFLICT, "agent_busy", true),
            ("cancelled", StatusCode::CONFLICT, "request_cancelled", false),
            ("Invalid source_path", StatusCode::BAD_REQUEST, "invalid_request", false),
            ("Image exceeds 10 MiB limit", StatusCode::BAD_REQUEST, "invalid_request", false),
            ("unexpected backend failure", StatusCode::BAD_GATEWAY, "session_error", true),
        ];
        for (message, expected_status, expected_error, expected_retryable) in cases {
            let (status, v) = body_json(agent_error_response(message)).await;
            assert_eq!(status, expected_status);
            assert_eq!(v["error"], expected_error);
            assert_eq!(v["retryable"], expected_retryable);
        }
    }

    #[tokio::test]
    async fn zstd_and_gzip_responses_round_trip() {
        let raw = serde_json::json!({"type": "ack", "data": "你好世界".repeat(2000)}).to_string();
        for (encoding, want_header) in [
            ("gzip, deflate, br, zstd", "zstd"),
            ("gzip", "gzip"),
            ("gzip;q=0", ""),
            ("zstd;q=0, *", "gzip"),
            ("*", "gzip"),
            ("gzip;q=0, zstd;q=0, *", ""),
            ("gzip;q=0.5, zstd;q=0.0", "gzip"),
        ] {
            let resp = json_bytes_response(raw.as_bytes().to_vec(), encoding).await;
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(
                resp.headers().get(header::CONTENT_ENCODING).and_then(|v| v.to_str().ok()),
                if want_header.is_empty() { None } else { Some(want_header) },
            );
            let bytes = axum::body::to_bytes(resp.into_body(), MAX_TRANSFER_BYTES).await.unwrap();
            let decoded = match want_header {
                "zstd" => {
                    use tokio::io::AsyncReadExt;
                    let mut dec = async_compression::tokio::bufread::ZstdDecoder::new(&bytes[..]);
                    let mut out = Vec::new();
                    dec.read_to_end(&mut out).await.unwrap();
                    out
                }
                "gzip" => {
                    use tokio::io::AsyncReadExt;
                    let mut dec = async_compression::tokio::bufread::GzipDecoder::new(&bytes[..]);
                    let mut out = Vec::new();
                    dec.read_to_end(&mut out).await.unwrap();
                    out
                }
                _ => bytes.to_vec(),
            };
            assert_eq!(decoded, raw.as_bytes());
        }
    }


    #[tokio::test]
    async fn truncated_reply_returns_retryable_error_without_parking_socket() {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel::<HubMessage>(8);
        register_agent(&state, "a1", tx, true).await;
        let (url, server) = serve(state.clone()).await;
        let agent_task = tokio::spawn(async move {
            let Some(HubMessage::SessionManagerOpen { ticket }) = rx.recv().await else { panic!() };
            let (mut ws, _) = tokio_tungstenite::connect_async(upgrade_request(&url, &ticket)).await.unwrap();
            assert!(matches!(ws.next().await, Some(Ok(ClientMessage::Text(_)))));
            let part = serde_json::to_vec(&SessionManagerResponse::Ack).unwrap();
            ws.send(ClientMessage::Binary(tunnel::encode_data(&part, true).unwrap().into())).await.unwrap();
            // Drop the socket mid-reply instead of sending EOF.
            drop(ws);
        });
        let resp = call(state.clone(), "a1", SessionManagerRequest::GetSettings).await;
        let (status, v) = body_json(resp).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(v["error"], "session_unavailable");
        assert_eq!(v["retryable"], true);
        let pool = state.inner.read().await.agents.get("a1").unwrap().session_pool.clone();
        assert!(pool.idle.lock().unwrap().is_empty());
        assert_eq!(pool.lanes.available_permits(), MAX_LANES);
        agent_task.await.unwrap();
        server.abort();
    }
}

#[cfg(test)]
mod scan_capability_tests {
    use super::*;

    #[test]
    fn scan_tasks_capability_and_limit_zero_rules() {
        assert!(requires_scan_tasks(&SessionManagerRequest::StartSessionScan { provider_ids: None, force: false }));
        assert!(requires_scan_tasks(&SessionManagerRequest::ControlSessionIndex { action: filebox_protocol::session_manager::SessionIndexControl::Pause }));
        assert!(requires_scan_tasks(&SessionManagerRequest::ClearSessionCache));
        assert!(!requires_scan_tasks(&SessionManagerRequest::GetSessionIndexStatus));
        assert!(!requires_scan_tasks(&SessionManagerRequest::CancelSessionContentSearch { request_id: "abc".into() }));
        assert!(validate_request(&SessionManagerRequest::ListSessionPage { offset: None, limit: Some(0), provider_ids: None }).is_err());
        assert!(validate_request(&SessionManagerRequest::ListSessionPage { offset: None, limit: Some(500), provider_ids: None }).is_ok());
        assert!(validate_request(&SessionManagerRequest::ListSessionPage { offset: None, limit: Some(501), provider_ids: None }).is_err());
    }
}
