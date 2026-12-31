// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Agent wiring for session_manager.
// <FILEBOX_SPECIFIC_CODE>
// Bridge between Hub WSS SessionManagerRequest envelopes and the local session_manager crate.
// Blocking work runs on spawn_blocking with reserved queue slots, semaphores and cancel flags so
// heartbeats, directory listings and Cancel keep flowing on the main WebSocket loop.
use super::*;
use ::session_manager as sm_crate;
use base64::Engine;
use filebox_protocol::session_manager::{
    SessionManagerRequest as SessionReq, SessionManagerResponse as SessionResp,
};

const MAX_TRANSFER_BYTES: usize = 16 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

struct SessionMapsGuard {
    flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    search_ids: Arc<Mutex<HashMap<String, String>>>,
    key: String,
}

impl Drop for SessionMapsGuard {
    fn drop(&mut self) {
        if let Ok(mut m) = self.flags.lock() { m.remove(&self.key); }
        if let Ok(mut m) = self.search_ids.lock() { m.remove(&self.key); }
    }
}

fn send_control(control_tx: &mpsc::Sender<Message>, msg: &AgentMessage) -> Result<(), DisconnectReason> {
    let text = serde_json::to_string(msg).map_err(|_| DisconnectReason::ControlQueueClosed)?;
    control_tx
        .try_send(Message::Text(text.into()))
        .map_err(|_| DisconnectReason::ControlQueueClosed)
}

fn error_frame(req_id: String, message: String) -> AgentMessage {
    AgentMessage::SessionManagerResponse { req_id, response: None, error: Some(message) }
}

impl ConnectionSession<'_> {
    pub(super) fn handle_session_manager(&mut self, message: HubMessage) -> Result<(), DisconnectReason> {
        let HubMessage::SessionManagerRequest { req_id, request } = message else {
            return Ok(());
        };

        // Reserve one bounded outbound queue slot up front so responses cannot pile up in RAM.
        let Ok(queue_permit) = self.session_mgr_tx.clone().try_reserve_owned() else {
            let busy = error_frame(req_id, "agent_busy: session manager reply queue is full".into());
            return send_control(&self.control_tx, &busy);
        };
        let Ok(admission) = self.session_mgr_admission.clone().try_acquire_owned() else {
            let busy = error_frame(req_id, "agent_busy: too many session manager requests in flight".into());
            return send_control(&self.control_tx, &busy);
        };

        let global_workers = self.runtime.session_mgr_workers.clone();
        let flags_map = self.runtime.session_mgr_flags.clone();
        let search_ids_map = self.runtime.session_mgr_search_ids.clone();
        let service = self.runtime.session_mgr_service.clone();

        self.tasks.spawn(async move {
            let _admission = admission;
            let Ok(Ok(global_permit)) =
                tokio::time::timeout(Duration::from_secs(15), global_workers.acquire_owned()).await
            else {
                queue_permit.send(error_frame(req_id, "agent_busy: session manager worker pool is busy".into()));
                return;
            };
            let _global_permit = global_permit;

            let flag = Arc::new(AtomicBool::new(false));
            if let Ok(mut m) = flags_map.lock() {
                m.insert(req_id.clone(), flag.clone());
            }
            let _guard = SessionMapsGuard {
                flags: flags_map,
                search_ids: search_ids_map.clone(),
                key: req_id.clone(),
            };

            let worker_req_id = req_id.clone();
            let join = tokio::task::spawn_blocking(move || {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run_request(&service, request, &worker_req_id, &flag, &search_ids_map)
                }))
                .unwrap_or_else(|_| Err("Session operation failed safely; please retry.".to_string()))
            });

            let response = match join.await {
                Ok(Ok(value)) => AgentMessage::SessionManagerResponse { req_id, response: Some(value), error: None },
                Ok(Err(message)) => error_frame(req_id, message),
                Err(_) => error_frame(req_id, "Session worker was interrupted. Please retry.".into()),
            };
            queue_permit.send(response);
        });

        Ok(())
    }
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
    req_id: &str,
    flag: &Arc<AtomicBool>,
    search_ids: &Arc<Mutex<HashMap<String, String>>>,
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
            let search_id = client_id.filter(|id| valid_token(id)).unwrap_or_else(|| req_id.to_string());
            if let Ok(mut m) = search_ids.lock() {
                m.insert(req_id.to_string(), search_id.clone());
            }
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

    let encoded = serde_json::to_vec(&response).map_err(|e| e.to_string())?;
    if encoded.len() > MAX_TRANSFER_BYTES {
        return Err("Response exceeds the 16 MiB session transfer limit; narrow the request".into());
    }
    Ok(response)
}
// </FILEBOX_SPECIFIC_CODE>
