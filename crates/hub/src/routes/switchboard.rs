//! The Hub only relays authenticated control requests. Never open an outlet
//! here or expose it via /_fwd/. All bind decisions stay on the Agent.
use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use filebox_protocol::message::HubMessage;
use filebox_protocol::switchboard::SwitchboardUpdate;

use crate::state::{AppState, AuthenticatedSession};

pub(super) async fn status(
    State(state): State<AppState>, Path(id): Path<String>, Extension(session): Extension<AuthenticatedSession>,
) -> Response {
    relay(state, id, session, None).await
}

pub(super) async fn update(
    State(state): State<AppState>, Path(id): Path<String>, Extension(session): Extension<AuthenticatedSession>,
    Json(update): Json<SwitchboardUpdate>,
) -> Response {
    relay(state, id, session, Some(update)).await
}

async fn relay(state: AppState, id: String, session: AuthenticatedSession, update: Option<SwitchboardUpdate>) -> Response {
    let req_id = format!("switchboard_{}", uuid::Uuid::new_v4());
    let message = HubMessage::SwitchboardRequest { req_id: req_id.clone(), update };
    let mut value = match super::request_agent_once(&state, &session.principal_id, &id, req_id, message).await {
        Ok(value) => value,
        Err(response) => return response,
    };
    if value["error"] == "backend_offline" {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(value)).into_response();
    }
    if value["type"] != "switchboard_response" {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    if let Some(error) = value["error"].as_str() {
        return (StatusCode::CONFLICT, Json(serde_json::json!({
            "error": "switchboard_rejected", "message": error,
        }))).into_response();
    }
    if !value["board"].is_object() { return StatusCode::BAD_GATEWAY.into_response(); }
    Json(value["board"].take()).into_response()
}
