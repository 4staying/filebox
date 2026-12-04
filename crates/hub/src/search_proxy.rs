use crate::agent_requests::{cleanup_pending, PendingResponseCleanup};
use std::time::Duration;

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use filebox_protocol::message::HubMessage;
use filebox_protocol::search::SearchMode;
use serde::Deserialize;
use uuid::Uuid;

use crate::state::{
    AppState, AuthenticatedSession, PendingResponse, MAX_PENDING_RESPONSES,
};

#[derive(Debug, Deserialize)]
pub struct WorkspaceSearchBody {
    pub mode: SearchMode,
    pub root: String,
    /// Directory within the root to search (rg/fd folder scope).
    #[serde(default)]
    pub path: String,
    pub query: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub max_results: Option<u32>,
    #[serde(default)]
    pub context: Option<u32>,
    /// Path-component names to skip (from the UI). Empty = no name skips.
    #[serde(default)]
    pub ignore: Vec<String>,
    /// Max directory depth under the search start. `None` / `0` = unlimited.
    #[serde(default)]
    pub max_depth: Option<u32>,
    /// Optional client correlation token echoed on the initial SSE progress
    /// event so the UI can bind Cancel to this request (not a stale one).
    #[serde(default)]
    pub client_nonce: Option<String>,
}

const MAX_IGNORE_NAMES: usize = 128;
const MAX_IGNORE_NAME_LEN: usize = 128;
const HARD_MAX_DEPTH: u32 = 256;

/// Workspace search with bounded waiting and cancellation on client disconnect.
pub async fn workspace_search_handler(
    State(state): State<AppState>,
    Extension(session): Extension<AuthenticatedSession>,
    Path(agent_id): Path<String>,
    Json(mut body): Json<WorkspaceSearchBody>,
) -> Response {
    if body.root.trim().is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "root is required",
            false,
        );
    }
    if body.root.contains('\0') || body.path.contains('\0') {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "root/path must not contain NUL",
            false,
        );
    }
    if path_has_dotdot(&body.path) {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "path must not contain '..'",
            false,
        );
    }
    let query = body.query.trim().to_string();
    if query.len() > 512 {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "query exceeds 512 characters",
            false,
        );
    }
    if body.mode == SearchMode::Content && query.is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "content search requires a non-empty query",
            false,
        );
    }
    if body.extensions.len() > 64 {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "too many extensions (max 64)",
            false,
        );
    }
    for ext in &body.extensions {
        if ext.len() > 32 || ext.contains('/') || ext.contains('\\') || ext.contains('\0') {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "invalid extension filter",
                false,
            );
        }
    }
    let ignore = match normalize_ignore_names(&body.ignore) {
        Ok(list) => list,
        Err(msg) => {
            return error_response(StatusCode::BAD_REQUEST, "invalid_request", msg, false);
        }
    };
    let max_depth = body.max_depth.and_then(|d| {
        if d == 0 {
            None
        } else {
            Some(d.min(HARD_MAX_DEPTH))
        }
    });

    let path = normalize_search_path(&body.path);
    let client_nonce = body
        .client_nonce
        .take()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.len() <= 128);

    let inner = state.inner.read().await;
    let agent = match inner.agents.get(&agent_id) {
        Some(a) => a,
        None => {
            return error_response(
                StatusCode::NOT_FOUND,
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

    if !agent.capabilities.workspace_search {
        return error_response(
            StatusCode::NOT_IMPLEMENTED,
            "unsupported",
            "This agent does not support workspace search — upgrade the agent",
            false,
        );
    }
    if body.mode == SearchMode::Folders && !agent.capabilities.workspace_search_folders {
        return error_response(
            StatusCode::NOT_IMPLEMENTED,
            "unsupported",
            "This agent does not support folder search — upgrade the agent",
            false,
        );
    }

    let req_id = format!("ws_search_{}", Uuid::new_v4());
    let extensions = if body.mode == SearchMode::Folders {
        Vec::new()
    } else {
        body.extensions
    };
    let msg = HubMessage::WorkspaceSearchRequest {
        req_id: req_id.clone(),
        mode: body.mode,
        root: body.root.trim().to_string(),
        path,
        query,
        extensions,
        max_results: body.max_results,
        context: body.context,
        ignore,
        max_depth,
    };

    let (resp_tx, mut resp_rx, response_owner) = crate::agent_requests::response_channel();
    let send_ok = {
        let mut pending = inner.pending_responses.write().await;
        if pending.len() >= MAX_PENDING_RESPONSES {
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
            // Keep cancellation from observing the pending request until the
            // search is ordered on the Agent channel.
            inner.agents.send_to_agent(&agent_id, msg)
        }
    };

    drop(inner);
    if !send_ok {
        cleanup_pending(&state, &req_id).await;
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "backend_offline",
            "Failed to send request to agent",
            true,
        );
    }

    let guard = PendingResponseCleanup::new(state.clone(), req_id.clone(), Some(agent_id.clone()), response_owner);

    // Publish req_id immediately so the UI can Cancel via /api/cancel without
    // waiting for the final JSON body (long searches). Echo client_nonce when
    // present so the UI can ignore late progress from a superseded search.
    state
        .emit_sse(
            "progress",
            serde_json::json!({
                "req_id": req_id,
                "phase": "search",
                "processed": 0,
                "total": null,
                "message": "Search started",
                "client_nonce": client_nonce,
            }),
        )
        .await;


    // Long trees are expected; client Cancel / disconnect still aborts via
    // the request guard. Soft ceiling keeps a stuck agent from holding the slot forever.
    let resp = tokio::time::timeout(Duration::from_secs(10 * 60), resp_rx.recv()).await;
    guard.finish(!matches!(resp, Ok(Some(_)))).await;

    match resp {
        Ok(Some(value)) => {
            // Compact payload + req_id so the UI can cancel via /api/cancel.
            let result = value.get("result").cloned().unwrap_or(serde_json::Value::Null);
            let raw_error = value.get("error").and_then(|v| v.as_str());
            // Hub cancel injects {state:"cancelled", error:"cancelled"} without result.
            let cancelled = value
                .get("state")
                .and_then(|v| v.as_str())
                == Some("cancelled")
                || raw_error == Some("cancelled");
            let error = if cancelled {
                serde_json::json!("cancelled")
            } else {
                raw_error
                    .map(normalize_agent_search_error)
                    .map(serde_json::Value::from)
                    .unwrap_or(serde_json::Value::Null)
            };
            Json(serde_json::json!({
                "req_id": req_id,
                "result": result,
                "error": error,
            }))
            .into_response()
        }
        _ => {
            // Timeout: the request guard has cancelled the agent worker.
            error_response(
                StatusCode::GATEWAY_TIMEOUT,
                "request_timeout",
                "Agent did not respond in time",
                true,
            )
        }
    }
}

fn normalize_agent_search_error(error: &str) -> &'static str {
    if error == "agent_internal_error" {
        return "agent_internal_error";
    }
    if error.starts_with("Invalid regex:") {
        return "invalid_search_pattern";
    }
    if error.contains("not a directory") || error.starts_with("Path not found:") {
        return "search_path_unavailable";
    }
    if error.starts_with("Root '") {
        return "root_unavailable";
    }
    if error == "Content search requires a non-empty query"
        || error == "Path must not contain NUL"
    {
        return "invalid_request";
    }
    "search_failed"
}

fn normalize_search_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == "./" {
        return "/".to_string();
    }
    let trimmed = trimmed.strip_prefix("./").unwrap_or(trimmed);
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    }
}



fn path_has_dotdot(path: &str) -> bool {
    path.split(['/', '\\']).any(|part| part == "..")
}

/// Validate one path-component ignore name (exact match, not a glob).
fn validate_ignore_name(name: &str) -> Result<(), &'static str> {
    if name.is_empty() || name == "." || name == ".." {
        return Err("invalid ignore name");
    }
    if name.len() > MAX_IGNORE_NAME_LEN {
        return Err("ignore name too long (max 128)");
    }
    for ch in name.chars() {
        if ch == '/' || ch == '\\' {
            return Err("ignore names must be single path components (no slashes)");
        }
        if ch == '\0' || ch.is_control() {
            return Err("ignore names must not contain control characters");
        }
        // Matching is exact component equality — reject glob/shell metacharacters
        // so users are not surprised that `*.o` does nothing useful.
        if matches!(
            ch,
            '*' | '?' | '[' | ']' | '{' | '}' | '"' | '\'' | '`' | '<' | '>' | '|'
        ) {
            return Err(
                "ignore names must not contain glob or shell metacharacters (* ? [ ] { } quotes | < >)",
            );
        }
    }
    Ok(())
}

fn normalize_ignore_names(names: &[String]) -> Result<Vec<String>, &'static str> {
    if names.len() > MAX_IGNORE_NAMES {
        return Err("too many ignore names (max 128)");
    }
    let mut out = Vec::with_capacity(names.len().min(MAX_IGNORE_NAMES));
    for raw in names {
        let cleaned = raw.trim().trim_matches(['/', '\\']);
        if cleaned.is_empty() {
            continue;
        }
        validate_ignore_name(cleaned)?;
        if out
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(cleaned))
        {
            continue;
        }
        if out.len() >= MAX_IGNORE_NAMES {
            return Err("too many ignore names (max 128)");
        }
        out.push(cleaned.to_string());
    }
    Ok(out)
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
    use super::{
        normalize_agent_search_error, normalize_ignore_names, normalize_search_path,
        path_has_dotdot,
    };

    #[test]
    fn rejects_dotdot_components_only() {
        assert!(path_has_dotdot("../x"));
        assert!(path_has_dotdot("a/../b"));
        assert!(path_has_dotdot(r"a\..\b"));
        assert!(!path_has_dotdot("a/b"));
        assert!(!path_has_dotdot("foo..bar"));
        assert!(!path_has_dotdot(""));
    }

    #[test]
    fn normalizes_folder_path() {
        assert_eq!(normalize_search_path(""), "/");
        assert_eq!(normalize_search_path("."), "/");
        assert_eq!(normalize_search_path("./"), "/");
        assert_eq!(normalize_search_path("./src"), "/src");
        assert_eq!(normalize_search_path("src"), "/src");
        assert_eq!(normalize_search_path("/src/lib"), "/src/lib");
    }

    #[test]
    fn normalize_ignore_names_strips_and_dedupes() {
        let list = normalize_ignore_names(&[
            " venv ".into(),
            "venv".into(),
            "renv".into(),
            "".into(),
            "venv/".into(),
        ])
        .unwrap();
        assert_eq!(list, vec!["venv".to_string(), "renv".to_string()]);
    }

    #[test]
    fn normalize_ignore_names_rejects_paths_and_dotdot() {
        assert!(normalize_ignore_names(&["a/b".into()]).is_err());
        assert!(normalize_ignore_names(&["..".into()]).is_err());
        assert!(normalize_ignore_names(&[".".into()]).is_err());
        assert!(normalize_ignore_names(&[r"a\b".into()]).is_err());
    }

    #[test]
    fn normalize_ignore_names_rejects_controls_and_metacharacters() {
        assert!(normalize_ignore_names(&["venv\0x".into()]).is_err());
        assert!(normalize_ignore_names(&["foo\nbar".into()]).is_err());
        assert!(normalize_ignore_names(&["*.o".into()]).is_err());
        assert!(normalize_ignore_names(&["foo?".into()]).is_err());
        assert!(normalize_ignore_names(&["{dist,build}".into()]).is_err());
        assert!(normalize_ignore_names(&["a\"b".into()]).is_err());
        assert!(normalize_ignore_names(&["a|b".into()]).is_err());
    }

    #[test]
    fn normalize_ignore_names_allows_common_dir_names() {
        let list = normalize_ignore_names(&[
            ".venv".into(),
            "node_modules".into(),
            "__pycache__".into(),
            ".cache".into(),
            "目标".into(),
        ])
        .unwrap();
        assert_eq!(
            list,
            vec![
                ".venv".to_string(),
                "node_modules".to_string(),
                "__pycache__".to_string(),
                ".cache".to_string(),
                "目标".to_string(),
            ]
        );
    }

    #[test]
    fn normalize_ignore_names_rejects_too_many() {
        let names: Vec<String> = (0..129).map(|i| format!("d{i}")).collect();
        assert!(normalize_ignore_names(&names).is_err());
    }

    #[test]
    fn agent_search_errors_are_reduced_to_stable_codes() {
        assert_eq!(
            normalize_agent_search_error("Invalid regex: external engine detail"),
            "invalid_search_pattern"
        );
        assert_eq!(
            normalize_agent_search_error("Root 'docs' path '/private/mount' is not accessible"),
            "root_unavailable"
        );
        assert_eq!(
            normalize_agent_search_error("unexpected OS error containing a local path"),
            "search_failed"
        );
    }
}
