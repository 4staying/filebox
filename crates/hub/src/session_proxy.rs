// <FILEBOX_SPECIFIC_CODE>
// Hub-side relay for the read-only session manager. The browser talks to the
// Hub over HTTPS; the Hub correlates one request/response pair with the Agent
// over WSS, bounds waiting per request kind, and cancels the Agent worker on
// timeout or browser disconnect.
// </FILEBOX_SPECIFIC_CODE>

use crate::agent_requests::{cleanup_pending, PendingResponseCleanup};
use std::time::Duration;

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use filebox_protocol::message::HubMessage;
use filebox_protocol::session_manager::SessionManagerRequest;
use uuid::Uuid;

use crate::state::{
    AppState, AuthenticatedSession, PendingResponse, MAX_PENDING_RESPONSES,
};

const MAX_PROVIDER_ID_LEN: usize = 64;
const MAX_SOURCE_PATH_LEN: usize = 8192;
const MAX_QUERY_LEN: usize = 512;
const MAX_PROVIDER_IDS: usize = 32;
const MAX_REQUEST_ID_LEN: usize = 256;

const TIMEOUT_LIST_SESSIONS: Duration = Duration::from_secs(90);
const TIMEOUT_SEARCH: Duration = Duration::from_secs(60);
const TIMEOUT_TRANSCRIPT: Duration = Duration::from_secs(45);
const TIMEOUT_BLOCK_CONTENT: Duration = Duration::from_secs(30);
const TIMEOUT_DEFAULT: Duration = Duration::from_secs(20);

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
    if trimmed.len() > MAX_QUERY_LEN {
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
    if value.len() > MAX_REQUEST_ID_LEN {
        return Err("request_id exceeds 256 characters");
    }
    Ok(())
}

/// Relay one browser session-manager request to the Agent and return the
/// domain response as HTTP 200 JSON (the frontend handles `type: "error"`).
pub async fn session_manager_handler(
    State(state): State<AppState>,
    Extension(session): Extension<AuthenticatedSession>,
    Path(agent_id): Path<String>,
    Json(body): Json<SessionManagerRequest>,
) -> Response {
    let timeout = match validate_request(&body) {
        Ok(timeout) => timeout,
        Err(message) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                message,
                false,
            );
        }
    };

    let inner = state.inner.read().await;
    let agent = match inner.agents.get(&agent_id) {
        Some(agent) => agent,
        None => {
            return error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "backend_offline",
                &format!("Agent {} not found or offline", agent_id),
                true,
            );
        }
    };
    if agent.status == crate::agent_registry::AgentStatus::Offline {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "backend_offline",
            &format!("Agent {} is offline", agent_id),
            true,
        );
    }
    if !agent.capabilities.session_manager {
        return error_response(
            StatusCode::NOT_IMPLEMENTED,
            "unsupported",
            "This Agent does not support session browsing; update the Agent.",
            false,
        );
    }

    let req_id = format!("sm_{}", Uuid::new_v4());
    let msg = HubMessage::SessionManagerRequest {
        req_id: req_id.clone(),
        request: body,
    };

    let (resp_tx, mut resp_rx, response_owner) = crate::agent_requests::response_channel();
    let mut overloaded = false;
    let send_ok = {
        let mut pending = inner.pending_responses.write().await;
        if pending.len() >= MAX_PENDING_RESPONSES {
            overloaded = true;
            false
        } else {
            pending.insert(
                req_id.clone(),
                PendingResponse {
                    tx: resp_tx,
                    agent_id: agent_id.clone(),
                    connection_id: agent.connection_id,
                    session_id: Some(session.principal_id.clone()),
                    desired_roots: None,
                    desired_collections: None,
                },
            );
            // Enqueue while the pending map is still locked so a subsequent
            // Cancel can never overtake this request on the Agent channel.
            inner.agents.send_to_agent(&agent_id, msg)
        }
    };
    drop(inner);

    if overloaded {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "hub_overloaded",
            "The Hub is busy waiting for Agent responses. Retry shortly.",
            true,
        );
    }
    let guard = PendingResponseCleanup::new(
        state.clone(),
        req_id.clone(),
        Some(agent_id.clone()),
        response_owner,
    );
    if !send_ok {
        cleanup_pending(&state, &req_id).await;
        guard.finish(false).await;
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "backend_offline",
            "Failed to send request to agent",
            true,
        );
    }

    // On browser disconnect the guard's Drop sends Cancel for this request.
    let resp = tokio::time::timeout(timeout, resp_rx.recv()).await;
    guard.finish(!matches!(resp, Ok(Some(_)))).await;

    match resp {
        Ok(Some(value)) => {
            if let Some(err) = value
                .get("error")
                .and_then(|v| v.as_str())
                .filter(|err| !err.is_empty())
            {
                return agent_error_response(err);
            }
            if let Some(response) = value.get("response") {
                if !response.is_null() {
                    return Json(response.clone()).into_response();
                }
            }
            error_response(
                StatusCode::BAD_GATEWAY,
                "session_error",
                "Agent returned an unexpected session manager response",
                true,
            )
        }
        _ => error_response(
            StatusCode::GATEWAY_TIMEOUT,
            "request_timeout",
            "Agent did not respond in time",
            true,
        ),
    }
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
    } else if err.contains("Invalid") || err.contains("exceeds") {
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
    use filebox_protocol::message::AgentMessage;
    use filebox_protocol::resources::Capabilities;
    use filebox_protocol::session_manager::SessionManagerResponse;
    use std::sync::Arc;
    use tokio::sync::{mpsc, Notify};

    fn test_config() -> crate::config::HubConfig {
        crate::config::HubConfig {
            listen_addr: "127.0.0.1:0".parse().unwrap(),
            agent_token_hash: "fake-hash".to_string(),
            users: vec![],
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

    /// Mock Agent that answers one SessionManagerRequest with a fixed domain
    /// response, mirroring the real Agent response envelope.
    fn spawn_mock_agent(
        state: AppState,
        response: SessionManagerResponse,
    ) -> (mpsc::Sender<HubMessage>, tokio::task::JoinHandle<()>) {
        let (tx, mut rx) = mpsc::channel::<HubMessage>(8);
        let handle = tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                let HubMessage::SessionManagerRequest { req_id, .. } = msg else {
                    continue;
                };
                let reply = AgentMessage::SessionManagerResponse {
                    req_id: req_id.clone(),
                    response: Some(response.clone()),
                    error: None,
                };
                let value = serde_json::to_value(&reply).unwrap();
                let pending_arc = state.inner.read().await.pending_responses.clone();
                let mut pending = pending_arc.write().await;
                if let Some(entry) = pending.remove(&req_id) {
                    let _ = entry.tx.send(value).await;
                }
                break;
            }
        });
        (tx, handle)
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
}