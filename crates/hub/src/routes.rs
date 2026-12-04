use axum::http::{header, HeaderName, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use tower_http::cors::{AllowOrigin, CorsLayer};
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
        .route("/api/agents/{agent_id}/forwards", get(forwards::list).post(forwards::add).patch(forwards::patch).delete(forwards::remove))
        .route("/api/events", get(events::sse_handler))
        .route("/api/session/logout", post(session_logout_handler))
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
        .route(
            "/api/agents/{agent_id}/office-convert",
            post(crate::office_proxy::office_convert_handler),
        )
        // Temp-folder uploads: body limit overridden per-route (the global
        // router limit is 1 MB; uploads may be up to the hub's 64 MiB cap).
        .route(
            "/api/agents/{agent_id}/temp-upload",
            post(crate::temp_proxy::temp_upload_handler)
                .layer(axum::extract::DefaultBodyLimit::max(
                    crate::temp_proxy::TEMP_UPLOAD_MAX_BODY_BYTES,
                )),
        )
        .route(
            "/api/agents/{agent_id}/temp-cleanup",
            post(crate::temp_proxy::temp_cleanup_handler),
        )
        .route("/api/cancel", post(cancel_handler));
    let protected = if crate::ai_agents_proxy::AI_AGENTS_FEATURE_ENABLED {
        protected
            .route(
                "/api/agents/{agent_id}/ai-agents",
                post(crate::ai_agents_proxy::ai_agents_handler),
            )
            .route(
                "/api/agents/{agent_id}/ai-agents/settings",
                post(crate::ai_agents_proxy::ai_agents_settings_handler),
            )
    } else {
        protected
    };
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

    // CORS: mirror request origin so credentials work (browsers reject ACAO:* with credentials)
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::mirror_request())
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::PUT, Method::DELETE])
        .allow_headers([
            header::CONTENT_TYPE,
            header::COOKIE,
            header::RANGE,
            HeaderName::from_static("x-csrf-token"),
        ])
        .allow_credentials(true);

    let cors_app = Router::new()
        .merge(public)
        .merge(protected)
        .fallback_service(frontend)
        .layer(cors);

    Router::new()
        .merge(crate::fwd::router())
        .merge(preview_resources)
        .merge(cors_app)
        .layer(axum::extract::DefaultBodyLimit::max(1024 * 1024)) // 1MB max request body
        .layer(axum::middleware::from_fn(security_headers))
        .layer(axum::middleware::from_fn(cache_headers))
        .layer(axum::middleware::from_fn(crate::fwd::referer_fallback))
        .with_state(state)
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

use middleware::{security_headers, cache_headers, require_session};
use session::{pow_challenge_handler, session_exchange_handler, session_logout_handler, login_audit_handler};
use access::access_token_create_handler;
use preview::preview_session_create_handler;
pub(crate) use cancel::cancel_handler;
#[cfg(test)]
pub(crate) use cancel::CancelRequest;
use resources::{agents_list_handler, agent_detail_handler, agent_resources_handler, agent_resources_put_handler,
    add_root_handler, patch_root_handler, delete_root_handler};
use collections::{add_collection_handler, patch_collection_handler, delete_collection_handler};

#[cfg(test)]
mod tests;
