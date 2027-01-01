//! Browser → Hub → Agent temp-folder uploads and one-click cleanup.
//!
//! The hub is a pure relay with its own limits: it validates the file name,
//! requires an exact `Content-Length`, caps the body at
//! [`TEMP_UPLOAD_MAX_BODY_BYTES`], bounds concurrent uploads with a semaphore,
//! streams the body to the agent in [`FILE_CHUNK_MAX_BYTES`] chunks over the
//! existing WS channel, and cancels the agent-side session when the HTTP
//! client goes away. The agent remains the authority on what gets written
//! where — the hub never touches a filesystem.

use crate::agent_requests::{cleanup_pending, PendingResponseCleanup};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::StreamExt;
use serde::Deserialize;
use tokio::sync::mpsc;
use uuid::Uuid;

use filebox_protocol::message::{HubMessage, FILE_CHUNK_MAX_BYTES};
use filebox_protocol::temp::validate_upload_name;

use crate::state::{AppState, AuthenticatedSession, PendingResponse, MAX_PENDING_RESPONSES};

/// Hub-side hard cap on an upload request body. The agent may advertise a
/// smaller per-file cap; the effective limit is the minimum of the two.
pub const TEMP_UPLOAD_MAX_BODY_BYTES: usize = 64 * 1024 * 1024;

/// Wall-clock budget for the agent to acknowledge a full upload. Generous for
/// slow links (the body itself already streamed).
const TEMP_UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
/// Wall-clock budget for the request BODY to arrive/stream. A stalled client
/// must not hold a permit, a pending slot, and an agent staging session
/// forever. Above the frontend XHR timeout (130s) is irrelevant — the client
/// aborts first and the abort path cancels the agent session.
const TEMP_UPLOAD_BODY_TIMEOUT: Duration = Duration::from_secs(150);
/// Wall-clock budget for a cleanup round-trip.
const TEMP_CLEANUP_TIMEOUT: Duration = Duration::from_secs(60);
/// How long to wait for an upload permit under load before failing.
const TEMP_PERMIT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Deserialize)]
pub struct TempUploadParams {
    pub name: String,
}

pub async fn target_required() -> Response {
    error_response(StatusCode::PRECONDITION_REQUIRED, "temp_target_required",
        "Reload Filebox before modifying the temp folder.", false)
}

pub(crate) fn target_changed() -> Response {
    error_response(StatusCode::PRECONDITION_FAILED, "temp_target_changed",
        "The temp destination changed. Check the current folder before retrying.", false)
}

/// Look up a live, temp-capable agent. Returns `(connection_id,
/// max_file_bytes, max_total_bytes)` or an error response.
async fn resolve_temp_agent(
    state: &AppState,
    agent_id: &str,
    target_id: Uuid,
) -> Result<(u64, u64, u64), Response> {
    let inner = state.inner.read().await;
    let Some(agent) = inner.agents.get(agent_id) else {
        return Err(error_response(
            StatusCode::NOT_FOUND,
            "backend_offline",
            &format!("Agent {} not found or offline", agent_id),
            true,
        ));
    };
    if agent.status == crate::agent_registry::AgentStatus::Offline {
        return Err(error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "backend_offline",
            &format!("Agent {} is offline", agent_id),
            true,
        ));
    }
    if !agent.capabilities.temp_upload {
        return Err(error_response(
            StatusCode::NOT_IMPLEMENTED,
            "unsupported_feature",
            "This agent does not support the temp upload folder — upgrade the agent",
            false,
        ));
    }
    let Some(temp) = &agent.temp_root else {
        return Err(error_response(
            StatusCode::NOT_IMPLEMENTED,
            "unsupported_feature",
            "This agent did not advertise a temp upload folder",
            false,
        ));
    };
    // A user root with the same name shadows the temp folder: reads of that
    // name resolve to the user root, so an accepted upload would be
    // unbrowseable. The UI hides the Transfer view in this state
    // (`temp_root_name` is null) — the endpoint must refuse too.
    if agent.roots.iter().any(|r| r.name == temp.name) {
        return Err(error_response(
            StatusCode::NOT_IMPLEMENTED,
            "unsupported_feature",
            "A configured root shadows the temp upload folder name",
            false,
        ));
    }
    if agent.temp_target_id() != Some(target_id) {
        return Err(target_changed());
    }
    let max_file_bytes = temp.max_file_bytes.min(TEMP_UPLOAD_MAX_BODY_BYTES as u64);
    Ok((agent.connection_id, max_file_bytes, temp.max_total_bytes))
}

pub async fn temp_upload_handler(
    State(state): State<AppState>,
    Extension(session): Extension<AuthenticatedSession>,
    Path((agent_id, target_id)): Path<(String, Uuid)>,
    Query(params): Query<TempUploadParams>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    // Name shape is validated on both sides; the agent re-validates anyway.
    let name = match validate_upload_name(&params.name) {
        Ok(name) => name,
        Err(_) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "temp_name_invalid",
                "Upload file name must be a single, non-empty path component",
                false,
            )
        }
    };

    let (connection_id, max_file_bytes, max_total_bytes) =
        match resolve_temp_agent(&state, &agent_id, target_id).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };

    // A browser fetch/XHR with a Blob body always sends Content-Length; the
    // protocol needs the total up front, so require it instead of guessing.
    let total_size = match content_length(&headers) {
        Some(len) if len <= max_file_bytes => len,
        Some(_) => {
            return error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "temp_file_too_large",
                &format!("Uploads are limited to {} bytes", max_file_bytes),
                false,
            )
        }
        None => {
            return error_response(
                StatusCode::LENGTH_REQUIRED,
                "temp_length_required",
                "Content-Length is required for temp uploads",
                false,
            )
        }
    };

    // Fast-fail when this upload alone exceeds the advertised folder quota
    // (the agent re-checks the live total; this just spares the client from
    // relaying a body that cannot fit).
    if total_size > max_total_bytes {
        return error_response(
            StatusCode::INSUFFICIENT_STORAGE,
            "temp_quota_exceeded",
            "The temp folder is full. Clean it up and retry.",
            false,
        );
    }

    let _permit = match tokio::time::timeout(
        TEMP_PERMIT_TIMEOUT,
        state.temp_upload_semaphore.clone().acquire_owned(),
    )
    .await
    {
        Ok(Ok(permit)) => permit,
        _ => {
            return error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "hub_overloaded",
                "Too many concurrent uploads. Please retry shortly.",
                true,
            )
        }
    };

    let req_id = format!("temp_up_{}", Uuid::new_v4());
    let (resp_tx, mut resp_rx, response_owner) = crate::agent_requests::response_channel();
    let send_ok = {
        let inner = state.inner.read().await;
        // Validate again under the same registry lock as dispatch. Admission
        // may have waited for a permit while this Agent was being replaced.
        if inner.agents.get(&agent_id).and_then(|a| a.temp_target_id()) != Some(target_id) {
            return target_changed();
        }
        let mut pending = inner.pending_responses.write().await;
        if pending.len() >= MAX_PENDING_RESPONSES
            || !inner.agents.is_current_connection(&agent_id, connection_id) {
            false
        } else {
            pending.insert(
                req_id.clone(),
                PendingResponse {
                    tx: resp_tx,
                    agent_id: agent_id.clone(),
                    connection_id,
                    session_id: Some(session.principal_id.clone()),
                    desired_roots: None,
                    desired_collections: None,
                },
            );
            inner.agents.send_to_agent(
                &agent_id,
                HubMessage::TempUploadBegin {
                    req_id: req_id.clone(),
                    name: name.clone(),
                    total_size,
                },
            )
        }
    };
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

    // Stream the body to the agent in bounded chunks. Any failure cancels the
    // agent-side session (the guard stays armed through the failure return).
    // The whole streaming phase runs under a wall-clock budget so a stalled
    // client cannot hold the permit / pending slot / agent session forever.
    let stream_result = tokio::time::timeout(
        TEMP_UPLOAD_BODY_TIMEOUT,
        stream_upload_body(
            &state,
            &agent_id,
            connection_id,
            &req_id,
            state.activity.meter(&session.principal_id, &agent_id).upload(body),
            max_file_bytes,
            &mut resp_rx,
        ),
    )
    .await;

    let (received, buffer) = match stream_result {
        Ok(Ok(ok)) => ok,
        Ok(Err(response)) => {
            guard.finish(true).await;
            return response;
        }
        Err(_) => {
            // Body stalled past the budget: cancel the agent session.
            guard.finish(true).await;
            return error_response(
                StatusCode::REQUEST_TIMEOUT,
                "request_timeout",
                "The upload stalled before the body completed",
                true,
            );
        }
    };

    if received != total_size {
        // Client aborted early or lied about Content-Length.
        guard.finish(true).await;
        return error_response(
            StatusCode::BAD_REQUEST,
            "temp_upload_incomplete",
            "Upload body ended before the declared length",
            false,
        );
    }

    // Final chunk (may be empty for zero-byte files or exact block multiples).
    let final_offset = received - buffer.len() as u64;
    let ok = send_to_agent_await(
        &state,
        &agent_id,
        connection_id,
        HubMessage::TempUploadChunk {
            req_id: req_id.clone(),
            offset: final_offset,
            data: buffer,
            done: true,
        },
    )
    .await;
    if !ok {
        guard.finish(true).await;
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "backend_offline",
            "Agent went away mid-upload",
            true,
        );
    }

    let resp = tokio::time::timeout(TEMP_UPLOAD_TIMEOUT, resp_rx.recv()).await;
    guard.finish(!matches!(resp, Ok(Some(_)))).await;

    match resp {
        Ok(Some(value)) => {
            let raw_error = value.get("error").and_then(|v| v.as_str());
            if raw_error == Some("cancelled") {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "cancelled",
                    "Upload cancelled",
                    false,
                );
            }
            if let Some(error) = raw_error {
                return temp_error_response(error);
            }
            Json(serde_json::json!({
                "ok": true,
                "req_id": req_id,
                "name": value["name"],
                "size": value["size"],
            }))
            .into_response()
        }
        _ => {
            // The request guard has cancelled the staging session.
            error_response(
                StatusCode::GATEWAY_TIMEOUT,
                "request_timeout",
                "Agent did not respond in time",
                true,
            )
        }
    }
}

pub async fn temp_cleanup_handler(
    State(state): State<AppState>,
    Extension(session): Extension<AuthenticatedSession>,
    Path((agent_id, target_id)): Path<(String, Uuid)>,
) -> Response {
    let (connection_id, _max_file, _max_total) =
        match resolve_temp_agent(&state, &agent_id, target_id).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };

    let req_id = format!("temp_clean_{}", Uuid::new_v4());
    let (resp_tx, mut resp_rx, response_owner) = crate::agent_requests::response_channel();
    let send_ok = {
        let inner = state.inner.read().await;
        // Validate again under the same registry lock as dispatch. Admission
        // may have waited for a permit while this Agent was being replaced.
        if inner.agents.get(&agent_id).and_then(|a| a.temp_target_id()) != Some(target_id) {
            return target_changed();
        }
        let mut pending = inner.pending_responses.write().await;
        if pending.len() >= MAX_PENDING_RESPONSES
            || !inner.agents.is_current_connection(&agent_id, connection_id) {
            false
        } else {
            pending.insert(
                req_id.clone(),
                PendingResponse {
                    tx: resp_tx,
                    agent_id: agent_id.clone(),
                    connection_id,
                    session_id: Some(session.principal_id.clone()),
                    desired_roots: None,
                    desired_collections: None,
                },
            );
            inner.agents.send_to_agent(
                &agent_id,
                HubMessage::TempCleanupRequest {
                    req_id: req_id.clone(),
                },
            )
        }
    };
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

    let resp = tokio::time::timeout(TEMP_CLEANUP_TIMEOUT, resp_rx.recv()).await;
    guard.finish(!matches!(resp, Ok(Some(_)))).await;

    match resp {
        Ok(Some(value)) => {
            let raw_error = value.get("error").and_then(|v| v.as_str());
            if raw_error == Some("cancelled") || raw_error == Some("request_cancelled") {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "cancelled",
                    "Cleanup cancelled",
                    false,
                );
            }
            if let Some(error) = raw_error {
                return temp_error_response(error);
            }
            Json(serde_json::json!({
                "ok": true,
                "req_id": req_id,
                "removed": value["removed"],
                "freed_bytes": value["freed_bytes"],
            }))
            .into_response()
        }
        _ => error_response(
            StatusCode::GATEWAY_TIMEOUT,
            "request_timeout",
            "Agent did not respond in time",
            true,
        ),
    }
}

fn content_length(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
}

/// Send a hub→agent message with backpressure instead of `try_send`: a full
/// outbound queue must backpressure the upload relay, not abort it with a
/// spurious "agent went away" while the agent is healthy.
async fn send_to_agent_await(state: &AppState, agent_id: &str, connection_id: u64, msg: HubMessage) -> bool {
    let sender = {
        let inner = state.inner.read().await;
        inner.agents.get(agent_id)
            .filter(|a| a.connection_id == connection_id && a.status != crate::agent_registry::AgentStatus::Offline)
            .map(|a| a.sender.clone())
    };
    match sender {
        Some(sender) => matches!(tokio::time::timeout(
            Duration::from_secs(10), sender.send(msg),
        ).await, Ok(Ok(()))),
        None => false,
    }
}

/// Consume the request body and relay it to the agent in ≤
/// [`FILE_CHUNK_MAX_BYTES`] chunks. Returns `(received_bytes, tail_buffer)`
/// on clean EOF, or the error response to return. Never sends the final
/// `done` chunk — the caller does that after the length check. An agent-side
/// terminal error (e.g. a Begin quota rejection) races the body stream and
/// aborts the relay as soon as it arrives, so the client is not made to
/// upload the whole body into a rejection it could have learned upfront.
async fn stream_upload_body(
    state: &AppState,
    agent_id: &str,
    connection_id: u64,
    req_id: &str,
    body: Body,
    max_file_bytes: u64,
    resp_rx: &mut mpsc::Receiver<serde_json::Value>,
) -> Result<(u64, Vec<u8>), Response> {
    let mut received: u64 = 0;
    let mut buffer: Vec<u8> = Vec::with_capacity(FILE_CHUNK_MAX_BYTES as usize);
    let mut stream = body.into_data_stream();
    loop {
        let frame = tokio::select! {
            resp = resp_rx.recv() => {
                return Err(upload_stream_response_error(resp));
            }
            frame = stream.next() => frame,
        };
        let Some(frame) = frame else { break };
        let bytes = match frame {
            Ok(bytes) => bytes,
            Err(_) => {
                return Err(error_response(
                    StatusCode::BAD_REQUEST,
                    "temp_upload_interrupted",
                    "The upload body was interrupted",
                    false,
                ))
            }
        };
        match received.checked_add(bytes.len() as u64) {
            Some(total) if total <= max_file_bytes => received = total,
            _ => {
                return Err(error_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "temp_file_too_large",
                    &format!("Uploads are limited to {} bytes", max_file_bytes),
                    false,
                ))
            }
        }
        // HTTP data-frame boundaries are arbitrary. Fill and send exactly
        // one protocol block at a time; keep only a sub-block tail in memory.
        let mut remaining = bytes.as_ref();
        while !remaining.is_empty() {
            let take = remaining.len().min(FILE_CHUNK_MAX_BYTES as usize - buffer.len());
            buffer.extend_from_slice(&remaining[..take]);
            remaining = &remaining[take..];
            if buffer.len() == FILE_CHUNK_MAX_BYTES as usize {
                let data = std::mem::replace(&mut buffer, Vec::with_capacity(FILE_CHUNK_MAX_BYTES as usize));
                let offset = received - remaining.len() as u64 - data.len() as u64;
                let ok = tokio::select! {
                    resp = resp_rx.recv() => return Err(upload_stream_response_error(resp)),
                    ok = send_to_agent_await(
                        state, agent_id, connection_id,
                        HubMessage::TempUploadChunk { req_id: req_id.to_string(), offset, data, done: false },
                    ) => ok,
                };
                if !ok {
                    return Err(error_response(
                        StatusCode::SERVICE_UNAVAILABLE, "backend_offline",
                        "Agent went away mid-upload", true,
                    ));
                }
            }
        }
    }
    Ok((received, buffer))
}

// Used between HTTP frames and while a large frame is being re-chunked, so
// an Agent rejection can interrupt a blocked outbound send immediately.
fn upload_stream_response_error(value: Option<serde_json::Value>) -> Response {
    match value {
        None => error_response(StatusCode::SERVICE_UNAVAILABLE, "backend_offline", "Agent went away mid-upload", true),
        Some(value) => match value.get("error").and_then(|v| v.as_str()) {
            Some(error) => temp_error_response(error),
            None => error_response(
                StatusCode::BAD_GATEWAY, "agent_internal_error",
                "Agent responded before the upload completed", true,
            ),
        },
    }
}

/// Map agent `temp_*` error codes onto HTTP statuses.
fn temp_error_response(error: &str) -> Response {
    if error.split(':').next() == Some("temp_upload_stalled") {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE, "temp_upload_stalled",
            "The agent could not keep up with the upload. Retry shortly.", true,
        );
    }
    // Transport-level: agent disconnected/overloaded → retryable 503, never a
    // client-fault 400.
    if error == "backend_offline" || error.starts_with("agent_overloaded") {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "backend_offline",
            "Agent is busy or unreachable. Please retry shortly.",
            true,
        );
    }
    let (status, code) = match error {
        "temp_file_too_large" => (StatusCode::PAYLOAD_TOO_LARGE, "temp_file_too_large"),
        "temp_quota_exceeded" => (StatusCode::INSUFFICIENT_STORAGE, "temp_quota_exceeded"),
        "temp_name_invalid" => (StatusCode::BAD_REQUEST, "temp_name_invalid"),
        "temp_name_conflict" => (StatusCode::CONFLICT, "temp_name_conflict"),
        "temp_unavailable" | "unsupported_feature" => {
            (StatusCode::NOT_IMPLEMENTED, "unsupported_feature")
        }
        "temp_path_violation" | "temp_internal_error" => {
            (StatusCode::INTERNAL_SERVER_ERROR, "agent_internal_error")
        }
        _ => (StatusCode::BAD_REQUEST, error),
    };
    error_response(status, code, error, code == "agent_internal_error")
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

    async fn registered_agent(capacity: usize) -> (AppState, mpsc::Receiver<HubMessage>) {
        let state = AppState::new(&crate::config::HubConfig {
            listen_addr: "127.0.0.1:0".parse().unwrap(), agent_token_hash: "fake".into(), users: vec![],
            connection_mode: crate::config::ConnectionMode::Direct, ssh_hosts: vec![],
        }, false);
        let (sender, receiver) = mpsc::channel(capacity);
        state.inner.write().await.agents.register("agent".into(), "agent".into(), sender,
            std::sync::Arc::new(tokio::sync::Notify::new()), 0, vec![], 0, vec![], Default::default(), None);
        (state, receiver)
    }

    async fn replace_temp_agent(state: &AppState, path: &str) -> (Uuid, mpsc::Receiver<HubMessage>) {
        let (sender, receiver) = mpsc::channel(8);
        let mut inner = state.inner.write().await;
        let mut caps = filebox_protocol::resources::Capabilities::default();
        caps.temp_upload = true;
        let temp = filebox_protocol::resources::TempRootInfo {
            name: "temp".into(), path: path.into(), max_file_bytes: 256, max_total_bytes: 1024,
        };
        inner.agents.register("agent".into(), "agent".into(), sender,
            std::sync::Arc::new(tokio::sync::Notify::new()), 0, vec![], 0, vec![], caps, Some(temp));
        let id = inner.agents.get("agent").unwrap().to_info().temp_target_id.unwrap();
        (id, receiver)
    }

    fn session() -> Extension<AuthenticatedSession> {
        Extension(AuthenticatedSession { id: "test".into(), principal_id: "test".into() })
    }

    async fn upload(state: &AppState, id: Uuid) -> Response {
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_LENGTH, "1".parse().unwrap());
        temp_upload_handler(State(state.clone()), session(), Path(("agent".into(), id)),
            Query(TempUploadParams { name: "file.txt".into() }), headers, Body::from("x")).await
    }

    #[tokio::test]
    async fn stale_temp_commands_never_reach_the_replacement_agent() {
        let (state, _) = registered_agent(1).await;
        let (old, _) = replace_temp_agent(&state, "/first").await;
        for path in ["/replacement", "/first"] {
            let (current, mut agent) = replace_temp_agent(&state, path).await;
            assert_ne!(old, current);
            let clean = temp_cleanup_handler(State(state.clone()), session(), Path(("agent".into(), old))).await;
            assert_eq!(clean.status(), StatusCode::PRECONDITION_FAILED);
            assert_eq!(upload(&state, old).await.status(), StatusCode::PRECONDITION_FAILED);
            assert!(agent.try_recv().is_err());
            assert!(state.inner.read().await.pending_responses.read().await.is_empty());
        }
        assert_eq!(target_required().await.status(), StatusCode::PRECONDITION_REQUIRED);
    }

    #[tokio::test]
    async fn upload_rechecks_the_target_after_waiting_for_admission() {
        let (state, _) = registered_agent(1).await;
        let (old, _) = replace_temp_agent(&state, "/first").await;
        let permits = state.temp_upload_semaphore.available_permits() as u32;
        let held = state.temp_upload_semaphore.acquire_many(permits).await.unwrap();
        let mut waiting = std::pin::pin!(upload(&state, old));
        assert!(futures_util::poll!(&mut waiting).is_pending());
        let (_, mut agent) = replace_temp_agent(&state, "/second").await;
        drop(held);
        assert_eq!(waiting.await.status(), StatusCode::PRECONDITION_FAILED);
        assert!(agent.try_recv().is_err());
        assert!(state.inner.read().await.pending_responses.read().await.is_empty());
    }

    #[tokio::test]
    async fn arbitrary_http_frames_relay_as_bounded_sequential_chunks() {
        let cap = FILE_CHUNK_MAX_BYTES as usize;
        for sizes in [vec![0], vec![1], vec![cap], vec![2 * cap], vec![cap - 3, 10, 2 * cap + 7]] {
            let (state, mut agent) = registered_agent(16).await;
            let connection_id = state.inner.read().await.agents.get("agent").unwrap().connection_id;
            let (_reply_tx, mut replies) = mpsc::channel(8);
            let total: usize = sizes.iter().sum();
            let expected: Vec<_> = (0..total).map(|offset| (offset % 251) as u8).collect();
            let mut offset = 0;
            let frames: Vec<Result<Vec<u8>, std::io::Error>> = sizes.iter().map(|size| {
                let frame = expected[offset..offset + size].to_vec();
                offset += size;
                Ok(frame)
            }).collect();
            let body = Body::from_stream(futures_util::stream::iter(frames));
            let (received, tail) = stream_upload_body(&state, "agent", connection_id, "upload", body,
                8 * FILE_CHUNK_MAX_BYTES, &mut replies).await.unwrap();
            assert_eq!(received, total as u64);
            assert!(tail.len() < cap);
            let mut delivered = Vec::new();
            while let Ok(message) = agent.try_recv() {
                match message {
                    HubMessage::TempUploadChunk { req_id, offset, data, done } => {
                        assert_eq!(req_id, "upload");
                        assert_eq!(offset, delivered.len() as u64);
                        assert_eq!(data.len(), cap);
                        assert!(!done);
                        delivered.extend(data);
                    }
                    other => panic!("unexpected message {other:?}"),
                }
            }
            // The caller sends this tail as the final done frame, including
            // an empty one for zero-byte files and exact block multiples.
            assert_eq!(received - tail.len() as u64, delivered.len() as u64);
            delivered.extend(tail);
            assert_eq!(delivered, expected);
        }
    }

    #[tokio::test]
    async fn agent_rejection_interrupts_a_large_frame_waiting_for_send_capacity() {
        let (state, mut agent) = registered_agent(1).await;
        let connection_id = state.inner.read().await.agents.get("agent").unwrap().connection_id;
        assert!(send_to_agent_await(&state, "agent", connection_id, HubMessage::Ping).await);
        let (reply_tx, mut replies) = mpsc::channel(8);
        let relay = stream_upload_body(&state, "agent", connection_id, "upload",
            Body::from(vec![1u8; 3 * FILE_CHUNK_MAX_BYTES as usize]),
            4 * FILE_CHUNK_MAX_BYTES, &mut replies);
        tokio::pin!(relay);
        assert!(tokio::time::timeout(Duration::from_millis(20), relay.as_mut()).await.is_err());
        reply_tx.send(serde_json::json!({ "error": "temp_upload_stalled" })).await.unwrap();
        let response = tokio::time::timeout(Duration::from_secs(1), relay).await.unwrap().unwrap_err();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(matches!(agent.try_recv(), Ok(HubMessage::Ping)));
        assert!(agent.try_recv().is_err(), "relay continued sending after rejection");
    }

    #[tokio::test]
    async fn upload_congestion_has_a_stable_retryable_error_contract() {
        for error in ["temp_upload_stalled", "temp_upload_stalled: upload queue is full; retry upload"] {
            let response = temp_error_response(error);
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            let bytes = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
            let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(value["error"], "temp_upload_stalled");
            assert_eq!(value["retryable"], true);
            assert!(value["message"].as_str().unwrap().contains("Retry"));
        }
        assert_eq!(temp_error_response("temp_name_invalid").status(), StatusCode::BAD_REQUEST);
    }
}

#[cfg(test)]
mod generation_tests {
    use super::*;

    #[tokio::test]
    async fn upload_chunk_cannot_cross_to_a_replacement_connection() {
        let state = AppState::new(&crate::config::HubConfig {
            listen_addr: "127.0.0.1:0".parse().unwrap(), agent_token_hash: "fake".into(), users: vec![],
            connection_mode: crate::config::ConnectionMode::Direct, ssh_hosts: vec![],
        }, false);
        let (old_tx, _old_rx) = mpsc::channel(8);
        let (new_tx, mut new_rx) = mpsc::channel(8);
        let mut inner = state.inner.write().await;
        inner.agents.register("agent".into(), "old".into(), old_tx, std::sync::Arc::new(tokio::sync::Notify::new()),
            0, vec![], 0, vec![], filebox_protocol::resources::Capabilities::default(), None);
        let old_id = inner.agents.get("agent").unwrap().connection_id;
        inner.agents.register("agent".into(), "new".into(), new_tx, std::sync::Arc::new(tokio::sync::Notify::new()),
            0, vec![], 0, vec![], filebox_protocol::resources::Capabilities::default(), None);
        drop(inner);
        assert!(!send_to_agent_await(&state, "agent", old_id, HubMessage::TempUploadChunk {
            req_id: "upload".into(), offset: 0, data: vec![1], done: true,
        }).await);
        assert!(new_rx.try_recv().is_err());
    }
}
