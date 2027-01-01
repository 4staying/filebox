use super::*;
use serde::Deserialize;

/// Zero-JSON, zero-decompression routing for binary WebSocket `FileChunk` frames.
/// Extracts `req_id` from the fixed binary header in O(1) and delivers the raw
/// frame directly to the waiting HTTP consumer without touching `state.inner`.
pub(super) fn dispatch_binary(context: &AgentContext, bytes: axum::body::Bytes) {
    let Some(req_id) = filebox_protocol::binary_chunk::peek_req_id(&bytes) else {
        tracing::debug!(
            agent_id = %context.agent_id,
            bytes = bytes.len(),
            "Invalid binary agent frame"
        );
        return;
    };
    let pending = {
        let mut map = context.state.pending_binary_chunks.lock().unwrap();
        let matches = map.get(req_id).is_some_and(|p| {
            p.agent_id == context.agent_id && p.connection_id == context.connection_id
        });
        if matches {
            map.remove(req_id)
        } else {
            None
        }
    };
    if let Some(pending) = pending {
        pending.deliver(Ok(bytes));
    }
}

pub(super) async fn dispatch(context: &AgentContext, text: &str) {
    // Parse JSON once. Forward response values intact, including extension
    // fields used by rolling-upgrade peers. File bytes are decoded only by the
    // actual HTTP consumer, avoiding a redundant large base64 decode here.
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return; };
    if value["type"] == "file_chunk" {
        if valid_file_chunk(&value) {
            deliver_response(context, value).await;
        }
        return;
    }
    let Ok(message) = AgentMessage::deserialize(&value) else {
        // Never log raw text: an unexpected Auth can contain a token.
        tracing::debug!(agent_id = %context.agent_id, bytes = text.len(), "Invalid agent message");
        return;
    };
    match message {
        AgentMessage::TunnelFailed { ticket, code } => {
            let generation = {
                let inner = context.state.inner.read().await;
                let Some(agent) = inner.agents.get(&context.agent_id)
                    .filter(|a| a.connection_id == context.connection_id) else { return; };
                agent.forward_generation
            };
            let port = context.state.tunnels.fail(&ticket, &context.agent_id, generation, &code);
            if code == "port_not_trusted" {
                if let Some(port) = port {
                    let mut inner = context.state.inner.write().await;
                    if !inner.agents.is_current_connection(&context.agent_id, context.connection_id) { return; }
                    let agent = inner.agents.get_mut(&context.agent_id).expect("current connection");
                    for forward in &mut agent.forwards { if forward.port == port { forward.trusted = false; } }
                    AppState::emit_sse_locked(&inner, "forwards_updated", serde_json::json!({
                        "agent_id": context.agent_id, "port": port, "trusted": false,
                    })).await;
                }
            }
        }
        AgentMessage::ForwardsApplied { req_id, forwards_revision, forwards } => {
            let mut inner = context.state.inner.write().await;
            if !inner.agents.is_current_connection(&context.agent_id, context.connection_id) { return; }
            let agent = inner.agents.get_mut(&context.agent_id).expect("current connection");
            if forwards_revision > agent.forwards_revision {
                agent.forwards_revision = forwards_revision;
                agent.forwards = forwards;
                if agent.config_error_from_forwards {
                    agent.last_config_error = None;
                    agent.config_error_from_forwards = false;
                }
            }
            if agent.pending_forwards.as_ref().is_some_and(|(id, _)| id == &req_id) {
                agent.pending_forwards = None;
            }
            let link = agent.link;
            let supports_pair = agent.forward_instance.is_some();
            let generation = agent.forward_generation;
            let should_prewarm_mux = inner.agents.get(&context.agent_id).is_some_and(|agent| {
                agent.capabilities.port_forward
                    && agent.capabilities.tunnel_mux
                    && agent.forwards.iter().any(|f| f.trusted)
            });
            AppState::emit_sse_locked(&inner, "forwards_updated", serde_json::json!({
                "agent_id": context.agent_id, "forwards_revision": forwards_revision, "state": "applied",
                "forwards": inner.agents.get(&context.agent_id).map(|agent| &agent.forwards),
            })).await;
            if should_prewarm_mux {
                crate::fwd::prewarm_mux(&context.state, &context.agent_id, generation, link, supports_pair);
            }
            drop(inner);
        }
        AgentMessage::ForwardsRejected { req_id, error, message } => {
            let mut inner = context.state.inner.write().await;
            if !inner.agents.is_current_connection(&context.agent_id, context.connection_id) { return; }
            let agent = inner.agents.get_mut(&context.agent_id).expect("current connection");
            if agent.pending_forwards.as_ref().is_some_and(|(id, _)| id == &req_id) {
                agent.pending_forwards = None;
                agent.last_config_error = Some(message.clone());
                agent.config_error_from_forwards = true;
            }
            AppState::emit_sse_locked(&inner, "forwards_updated", serde_json::json!({
                "agent_id": context.agent_id, "state": "rejected", "error": error, "message": message,
            })).await;
        }
        AgentMessage::Heartbeat => {
            let mut inner = context.state.inner.write().await;
            if let Some(agent) = inner.agents.get_mut(&context.agent_id).filter(|a| a.connection_id == context.connection_id) {
                // Preserve heartbeat liveness without completing an RTT probe.
                agent.last_seen = std::time::Instant::now();
                agent.last_pong = Some(agent.last_seen);
                if agent.status == crate::agent_registry::AgentStatus::Slow {
                    agent.status = crate::agent_registry::AgentStatus::Online;
                }
            }
        }
        AgentMessage::Pong => {
            context.state.inner.write().await.agents.record_pong_for_connection(
                &context.agent_id, context.connection_id,
            );
        }
        message @ (AgentMessage::ResourcesApplied { .. }
        | AgentMessage::ResourcesRejected { .. }
        | AgentMessage::ResourcesUpdated { .. }
        | AgentMessage::CollectionsApplied { .. }
        | AgentMessage::CollectionsRejected { .. }
        | AgentMessage::CollectionsUpdated { .. }) => updates::dispatch(context, message).await,
        AgentMessage::FsListResponse { .. }
        | AgentMessage::FsStatResponse { .. }
        | AgentMessage::SysStatsResponse { .. }
        | AgentMessage::SwitchboardResponse { .. }
        | AgentMessage::WorkspaceSearchResponse { .. }
        | AgentMessage::OfficeConvertResponse { .. } => deliver_response(context, value).await,
        AgentMessage::SessionManagerOpenFailed { ticket } => {
            let inner = context.state.inner.read().await;
            if let Some(agent) = inner.agents.get(&context.agent_id) {
                if agent.connection_id == context.connection_id { agent.session_pool.fail(&ticket); }
            }
        }
        AgentMessage::TempUploadResponse { req_id, error, .. } => {
            deliver_temp(context, &req_id, value, false, error.is_none()).await;
        }
        AgentMessage::TempCleanupResponse { req_id, .. } => {
            // A failed or cancelled scan may already have removed files.
            deliver_temp(context, &req_id, value, true, true).await;
        }
        AgentMessage::Progress { req_id, phase, processed, total, message } => {
            let inner = context.state.inner.write().await;
            if !inner.agents.is_current_connection(&context.agent_id, context.connection_id) {
                return;
            }
            // Ignore late progress from cancelled/finished jobs. A stale Office
            // request id must not update a newer request after a reconnect.
            let owned = inner.pending_responses.read().await.get(&req_id).is_some_and(|p| {
                p.agent_id == context.agent_id && p.connection_id == context.connection_id
            });
            if owned {
                AppState::emit_sse_locked(&inner, "progress", serde_json::json!({
                    "req_id": req_id, "phase": phase, "processed": processed,
                    "total": total, "message": message,
                })).await;
            }
        }
        AgentMessage::Auth { .. } | AgentMessage::Register { .. } => {
            tracing::debug!(agent_id = %context.agent_id, "Ignoring post-handshake Auth/Register");
        }
        AgentMessage::FileChunk { .. } => unreachable!("file chunks use the wire-value path"),
    }
}

// Publish at the Agent completion boundary. A disconnected HTTP caller
// may have dropped its waiter while the filesystem operation was running.
async fn deliver_temp(
    context: &AgentContext, req_id: &str, value: serde_json::Value, cleanup: bool, changed: bool,
) {
    let inner = context.state.inner.write().await;
    if !inner.agents.is_current_connection(&context.agent_id, context.connection_id) {
        return;
    }
    let pending = responses::take_pending_locked(&inner, context, req_id).await;
    if changed {
        let mut data = serde_json::json!({
            "agent_id": context.agent_id,
            "operation": if cleanup { "cleanup" } else { "upload" },
        });
        if pending.is_some() {
            data["req_id"] = serde_json::json!(req_id);
        }
        AppState::emit_sse_locked(&inner, "temp_updated", data).await;
    }
    if let Some(pending) = pending {
        pending.deliver(value);
    }
}

async fn deliver_response(context: &AgentContext, value: serde_json::Value) {
    let Some(req_id) = value["req_id"].as_str() else { return; };
    if let Some(pending) = responses::take_pending_for_connection(context, req_id).await {
        pending.deliver(value);
    }
}

fn valid_file_chunk(value: &serde_json::Value) -> bool {
    let optional = |name: &str, valid: fn(&serde_json::Value) -> bool| {
        value.get(name).is_none_or(|v| v.is_null() || valid(v))
    };
    value["req_id"].is_string() && value["offset"].as_u64().is_some()
        && value["done"].is_boolean()
        && optional("error", serde_json::Value::is_string)
        && optional("file_size", |v| v.as_u64().is_some())
        && optional("modified", serde_json::Value::is_string)
        && (value["data"].is_string() || value["data"].as_array().is_some_and(|items| {
            items.iter().all(|v| v.as_u64().is_some_and(|n| n <= u8::MAX as u64))
        }))
}
