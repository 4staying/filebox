use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use tower_http::services::ServeDir;
use crate::state::AppState;
use crate::{events, fs_proxy, health, ws};

pub fn create_router(state: AppState) -> Router {
    // Public routes (no auth required)
    let public = Router::new()
        .route("/api/health", get(health::health_handler))
        .route("/api/pow/challenge", get(pow_challenge_handler))
        .route("/api/session/exchange", post(session_exchange_handler))
        .route("/ws/agent-data", get(crate::fwd::data_socket))
        .route("/ws/agent", get(ws::ws_handler));

    let preview_resources = Router::new().route(
        "/api/preview/{token}/{*resource_path}",
        get(fs_proxy::preview_resource_handler).options(fs_proxy::preview_options_handler),
    );

    // Protected routes (session cookie required)
    let protected = Router::new()
        .route("/api/agents/{agent_id}/switchboard", get(switchboard::status).post(switchboard::update))
        .route("/api/agents/{agent_id}/forwards", get(forwards::list).post(forwards::add).patch(forwards::patch).delete(forwards::remove))
        .route("/api/events", get(events::sse_handler))
        .route("/api/session/refresh", post(session::session_refresh_handler))
        .route("/api/session/logout", post(session_logout_handler))
        .route("/api/hub/activity", get(crate::activity::handler))
        .route("/api/audit/logins", get(login_audit_handler))
        .route("/api/agents", get(agents_list_handler))
        .route("/api/agents/{agent_id}", get(agent_detail_handler))
        .route(
            "/api/agents/{agent_id}/resources",
            get(agent_resources_handler),
        )
        .route(
            "/api/agents/{agent_id}/resources",
            put(agent_resources_put_handler),
        )
        .route("/api/agents/{agent_id}/roots", post(add_root_handler))
        .route(
            "/api/agents/{agent_id}/roots/{root_name}",
            patch(patch_root_handler),
        )
        .route(
            "/api/agents/{agent_id}/roots/{root_name}",
            delete(delete_root_handler),
        )
        .route(
            "/api/agents/{agent_id}/collections",
            post(add_collection_handler),
        )
        .route(
            "/api/agents/{agent_id}/collections/{collection_name}",
            patch(patch_collection_handler),
        )
        .route(
            "/api/agents/{agent_id}/collections/{collection_name}",
            delete(delete_collection_handler),
        )
        .route("/api/fs/list", get(fs_proxy::fs_list_handler))
        .route("/api/fs/stat", get(fs_proxy::fs_stat_handler))
        .route("/api/file/raw", get(fs_proxy::file_raw_handler))
        .route("/api/preview/sessions", post(preview_session_create_handler))
        .route("/api/access-tokens", post(access_token_create_handler))
        .route("/api/agents/{agent_id}/sys-stats", get(fs_proxy::sys_stats_handler))
        .route(
            "/api/agents/{agent_id}/workspace-search",
            post(crate::search_proxy::workspace_search_handler),
        )
        // <FILEBOX_SPECIFIC_CODE>
        .route(
            "/api/agents/{agent_id}/session-manager",
            post(crate::session_proxy::session_manager_handler)
                .layer(axum::extract::DefaultBodyLimit::max(filebox_protocol::session_manager::MAX_REQUEST_BYTES)),
        )
        // </FILEBOX_SPECIFIC_CODE>
        .route(
            "/api/agents/{agent_id}/office-convert",
            post(crate::office_proxy::office_convert_handler),
        )
        // Temp-folder uploads: body limit overridden per-route (the global
        // router limit is 1 MB; uploads may be up to the hub's 64 MiB cap).
        .route(
            "/api/agents/{agent_id}/temp-upload/{target_id}",
            post(crate::temp_proxy::temp_upload_handler)
                .layer(axum::extract::DefaultBodyLimit::max(
                    crate::temp_proxy::TEMP_UPLOAD_MAX_BODY_BYTES,
                )),
        )
        .route(
            "/api/agents/{agent_id}/temp-cleanup/{target_id}",
            post(crate::temp_proxy::temp_cleanup_handler),
        )
        // Old clients must reload before writing. A versioned path also
        // prevents a downgraded Hub from ignoring the precondition.
        .route("/api/agents/{agent_id}/temp-upload", post(crate::temp_proxy::target_required))
        .route("/api/agents/{agent_id}/temp-cleanup", post(crate::temp_proxy::target_required))
        .route("/api/cancel", post(cancel_handler));
    let protected = protected.layer(axum::middleware::from_fn_with_state(
        state.clone(),
        require_session,
    ));

    // Resolve frontend/dist.
    // Order: FILEBOX_FRONTEND_DIR env → cwd → walk up from binary location.
    let frontend_path = find_frontend_dist().unwrap_or_else(|| {
        eprintln!("[hub] WARNING: frontend/dist not found");
        eprintln!("[hub] Set FILEBOX_FRONTEND_DIR, run from a directory containing frontend/dist,");
        eprintln!("[hub] or place frontend/dist as a sibling of the binary's parent dir.");
        std::path::PathBuf::from("frontend/dist")
    });
    eprintln!("[hub] frontend: {}", frontend_path.display());

    fn find_frontend_dist() -> Option<std::path::PathBuf> {
        // 1. Explicit env override (highest priority)
        if let Ok(p) = std::env::var("FILEBOX_FRONTEND_DIR") {
            let path = std::path::PathBuf::from(&p);
            if path.exists() {
                return Some(path);
            }
            eprintln!(
                "[hub] WARNING: FILEBOX_FRONTEND_DIR={} does not exist, ignoring",
                p
            );
        }

        // 2. Check cwd first (common dev case: run from project root)
        let cwd_candidate = std::path::PathBuf::from("frontend/dist");
        if cwd_candidate.exists() {
            return Some(cwd_candidate);
        }

        // 3. Walk up from binary location, up to 5 levels
        let mut dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
        for _ in 0..5 {
            let candidate = dir.join("frontend/dist");
            if candidate.exists() {
                return Some(candidate);
            }
            if !dir.pop() {
                break;
            }
        }
        None
    }

    let frontend = ServeDir::new(frontend_path);

    // Same-origin only: do NOT mirror arbitrary Origin headers (with
    // allow_credentials that let a same-host, other-port page read the
    // non-HttpOnly CSRF cookie and call the API with the session cookie).
    // Same-origin requests need no CORS headers, and the Vite dev proxy
    // forwards `/api` server-side, so no CORS layer is needed.
    let app = Router::new()
        .merge(public)
        .merge(protected)
        .fallback_service(frontend);

    Router::new()
        .merge(crate::fwd::router())
        .merge(preview_resources)
        .merge(app)
        .layer(axum::extract::DefaultBodyLimit::max(1024 * 1024)) // 1MB max request body
        .layer(axum::middleware::from_fn(security_headers))
        .layer(axum::middleware::from_fn(cache_headers))
        .layer(axum::middleware::from_fn(crate::fwd::referer_fallback))
        .with_state(state)
}

async fn request_agent_once(
    state: &AppState,
    session_id: &str,
    agent_id: &str,
    req_id: String,
    msg: filebox_protocol::message::HubMessage,
) -> Result<serde_json::Value, Response> {
    use crate::agent_requests::{cleanup_pending as cleanup_pending_request, PendingResponseCleanup};
    use crate::state::{PendingResponse, MAX_PENDING_RESPONSES};

    let (resp_tx, mut resp_rx, response_owner) = crate::agent_requests::response_channel();
    let send_ok = {
        let inner = state.inner.read().await;
        let Some(agent) = inner.agents.get(agent_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({
                    "error": "backend_offline",
                    "message": format!("Agent {} not found or offline", agent_id),
                    "retryable": true,
                })),
            )
                .into_response());
        };
        if matches!(&msg, filebox_protocol::message::HubMessage::SwitchboardRequest { .. }) {
            if agent.status == crate::agent_registry::AgentStatus::Offline {
                return Err((StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({
                    "error": "backend_offline", "message": "Agent offline. Reconnect to manage local routes.",
                    "retryable": true,
                }))).into_response());
            }
            if !agent.capabilities.switchboard {
                return Err((StatusCode::BAD_REQUEST, Json(serde_json::json!({
                    "error": "unsupported_feature", "message": "Switchboard unavailable on this Agent.",
                }))).into_response());
            }
        }
        let connection_id = agent.connection_id;
        let mut pending = inner.pending_responses.write().await;
        if pending.len() >= MAX_PENDING_RESPONSES {
            return Err(hub_overloaded_response());
        }
        pending.insert(
            req_id.clone(),
            PendingResponse {
                tx: resp_tx,
                agent_id: agent_id.to_string(),
                connection_id,
                session_id: Some(session_id.to_string()),
                desired_roots: None,
                desired_collections: None,
            },
        );
        drop(pending);
        inner.agents.send_to_agent(agent_id, msg)
    };

    if !send_ok {
        cleanup_pending_request(state, &req_id).await;
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": "backend_offline",
                "message": "Failed to send request to agent",
                "retryable": true,
            })),
        )
        .into_response());
    }

    let cleanup = PendingResponseCleanup::new(state.clone(), req_id.clone(), Some(agent_id.to_string()), response_owner);
    let resp = tokio::time::timeout(std::time::Duration::from_secs(30), resp_rx.recv()).await;
    cleanup.finish(!matches!(resp, Ok(Some(_)))).await;
    match resp {
        Ok(Some(value)) => Ok(value),
        _ => Err((
            StatusCode::GATEWAY_TIMEOUT,
            Json(serde_json::json!({
                "error": "request_timeout",
                "message": "Agent did not respond in time",
                "retryable": true,
            })),
        )
            .into_response()),
    }
}

fn hub_overloaded_response() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "error": "hub_overloaded",
            "message": "The Hub is busy waiting for Agent responses. Retry shortly.",
            "retryable": true,
        })),
    )
        .into_response()
}

// Route assembly stays here; each feature owns its handlers and validation.
pub(crate) mod middleware;
mod session;
mod access;
mod preview;
mod cancel;
mod resources;
mod collections;
mod forwards;
mod switchboard;

use middleware::{security_headers, cache_headers, require_session};
use session::{pow_challenge_handler, session_exchange_handler, session_logout_handler, login_audit_handler};
use access::access_token_create_handler;
use preview::preview_session_create_handler;
pub(crate) use preview::request_preview_read_probe;
pub(crate) use cancel::cancel_handler;
#[cfg(test)]
pub(crate) use cancel::CancelRequest;
use resources::{agents_list_handler, agent_detail_handler, agent_resources_handler, agent_resources_put_handler,
    add_root_handler, patch_root_handler, delete_root_handler};
use collections::{add_collection_handler, patch_collection_handler, delete_collection_handler};

#[cfg(test)]
mod tests;
