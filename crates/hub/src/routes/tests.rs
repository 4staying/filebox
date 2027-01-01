use axum::extract::{Extension, State, Path};
use axum::http::{header, HeaderMap, HeaderValue, Method};
use crate::preview_doc;
use super::*;
use super::{middleware::*, preview::*, resources::*};
use crate::state::{AuthenticatedSession, GetAccessPurpose, GetAccessToken, PreviewSession, PREVIEW_SESSION_MAX_TOTAL, PREVIEW_SESSION_TTL, GET_ACCESS_TOKEN_TTL_EVENTS, GET_ACCESS_TOKEN_TTL_FILE};
use filebox_protocol::message::HubMessage;
use filebox_protocol::resources::{RootConfig, FileStat, FsEntryType, DesiredResources, TempRootInfo};
use tokio::sync::mpsc;
use filebox_protocol::message::AgentMessage;
use filebox_protocol::resources::Capabilities;
use std::sync::Arc;
use tokio::sync::Notify;
use tower::ServiceExt;

fn test_preview(session_id: &str, created_at: std::time::Instant) -> PreviewSession {
    PreviewSession {
        session_id: session_id.to_string(),
        agent_id: "agent".to_string(),
        root: "root".to_string(),
        root_path: "/tmp".into(),
        base_path: "".to_string(),
        absolute_base_url: "http://localhost".to_string(),
        created_at,
        expires_at: created_at + PREVIEW_SESSION_TTL,
        requests_served: 0,
        bytes_served: 0,
    }
}

#[tokio::test]
async fn file_raw_access_token_rejects_an_overlong_path() {
    let state = AppState::new(&test_config(), false);
    register_access_token_agent(&state, vec![access_token_test_root("root", true)], None).await;
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let response = create_router(state)
        .oneshot(
            axum::http::Request::builder()
                .method(Method::POST)
                .uri("/api/access-tokens")
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .header("x-csrf-token", session.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(
                    serde_json::json!({
                        "purpose": "file_raw",
                        "agent_id": "agent",
                        "root": "root",
                        "path": format!("/{}", "a".repeat(4096)),
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(value["message"], "path is too long");
}


fn test_config() -> crate::config::HubConfig {
    crate::config::HubConfig {
        listen_addr: "127.0.0.1:0".parse().unwrap(),
        agent_token_hash: "fake-hash".to_string(),
        users: vec![],
        connection_mode: crate::config::ConnectionMode::Direct,
        ssh_hosts: vec![],
    }
}

#[tokio::test]
async fn removed_terminal_routes_are_not_available() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = state.inner.write().await.sessions.create_session("admin", false);
    let app = create_router(state);
    for authenticated in [false, true] {
        for (method, path) in [
            (Method::POST, "/api/agents/legacy/terminal/ticket"),
            (Method::GET, "/api/agents/legacy/terminal/ws"),
            (Method::GET, "/api/agents/legacy/terminals"),
            (Method::DELETE, "/api/agents/legacy/terminals/shell"),
        ] {
            let mut request = axum::http::Request::builder().method(method).uri(path);
            if authenticated {
                request = request
                    .header(header::COOKIE, format!("filebox_session_92701c7f={}", session.session_id))
                    .header("x-csrf-token", &session.csrf_token);
            }
            let response = app.clone().oneshot(request.body(axum::body::Body::empty()).unwrap()).await.unwrap();
            assert!(matches!(response.status(), StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED),
                "{path}: {}", response.status());
        }
    }
}

fn test_session() -> Extension<AuthenticatedSession> {
    Extension(AuthenticatedSession {
        id: "test-session".to_string(),
        principal_id: "test-principal".to_string(),
    })
}

#[tokio::test]
async fn superseded_forward_waiter_does_not_report_agent_rejection() {
    let state = AppState::new(&test_config(), false);
    let (tx, mut rx) = mpsc::channel(8);
    register_preview_agent(&state, tx).await;
    state.inner.write().await.agents.get_mut("agent").unwrap().capabilities.port_forward = true;
    let pending_state = state.clone();
    let waiter = tokio::spawn(async move {
        super::forwards::add(State(pending_state), Path("agent".into()), Json(filebox_protocol::forwards::ForwardConfig {
            port: 9001, name: "first".into(), keep_prefix: false, trusted: false,
        })).await
    });
    let HubMessage::ForwardsSetDesired { req_id, desired_revision, mut forwards } = rx.recv().await.unwrap() else { panic!("expected forwards update"); };
    forwards.push(filebox_protocol::forwards::ForwardConfig { port: 9002, name: "second".into(), keep_prefix: false, trusted: false });
    {
        let mut inner = state.inner.write().await;
        let agent = inner.agents.get_mut("agent").unwrap();
        assert_eq!(agent.pending_forwards.as_ref().unwrap().0, req_id);
        agent.pending_forwards = Some(("newer-edit".into(), forwards));
        agent.forwards_desired_revision = desired_revision + 1;
    }
    state.emit_sse("forwards_updated", serde_json::json!({"agent_id":"agent"})).await;
    let response = tokio::time::timeout(std::time::Duration::from_secs(1), waiter).await.unwrap().unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["ok"], true);
    assert_eq!(body["state"], "superseded");
    assert_eq!(state.inner.read().await.agents.get("agent").unwrap().pending_forwards.as_ref().unwrap().0, "newer-edit");
}

async fn register_preview_agent(
    state: &AppState,
    tx: mpsc::Sender<HubMessage>,
) {
    let mut inner = state.inner.write().await;
    inner.agents.register(
        "agent".to_string(),
        "MockAgent".to_string(),
        tx,
        Arc::new(Notify::new()),
        0,
        vec![RootConfig {
            name: "root".to_string(),
            path: "/tmp".to_string(),
            enabled: true,
            pinned_folders: vec![],
        }],
        0,
        vec![],
        Capabilities::default(),
        None,
    );
}

fn access_token_test_root(name: &str, enabled: bool) -> RootConfig {
    RootConfig {
        name: name.to_string(),
        path: "/tmp".to_string(),
        enabled,
        pinned_folders: vec![],
    }
}

fn access_token_test_temp_root() -> TempRootInfo {
    TempRootInfo {
        name: "agent-temp-copied-file".to_string(),
        path: "/tmp/agent-temp-copied-file".to_string(),
        max_file_bytes: 1024,
        max_total_bytes: 4096,
    }
}

async fn register_access_token_agent(
    state: &AppState,
    roots: Vec<RootConfig>,
    temp_root: Option<TempRootInfo>,
) {
    let (tx, _rx) = mpsc::channel(256);
    let mut capabilities = Capabilities::default();
    capabilities.temp_upload = temp_root.is_some();
    let mut inner = state.inner.write().await;
    inner.agents.register(
        "agent".to_string(),
        "MockAgent".to_string(),
        tx,
        Arc::new(Notify::new()),
        0,
        roots,
        0,
        vec![],
        capabilities,
        temp_root,
    );
}

async fn mint_file_raw_access_token(
    state: &AppState,
    root: &str,
) -> (StatusCode, serde_json::Value) {
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let app = create_router(state.clone());
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .method(Method::POST)
                .uri("/api/access-tokens")
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .header("x-csrf-token", session.csrf_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(
                    serde_json::json!({
                        "purpose": "file_raw",
                        "agent_id": "agent",
                        "root": root,
                        "path": "/file.txt",
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

async fn send_agent_value(state: &AppState, req_id: &str, value: serde_json::Value) {
    let pending_arc = state.inner.read().await.pending_responses.clone();
    let mut pending = pending_arc.write().await;
    if let Some(pending) = pending.remove(req_id) {
        let _ = pending.tx.send(value).await;
    }
}

fn html_file_stat(path: &str) -> FileStat {
    FileStat {
        path: path.to_string(),
        entry_type: FsEntryType::File,
        size: 128,
        modified: None,
        permissions: None,
        denied: false,
    }
}

#[tokio::test]
async fn preview_resource_route_does_not_mirror_third_party_origin() {
    let app = create_router(AppState::new(&test_config(), true));
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/preview/missing/index.js")
                .header(header::ORIGIN, "https://evil.example")
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        response.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
        Some(&HeaderValue::from_static("null"))
    );
}

#[tokio::test]
async fn api_routes_do_not_mirror_foreign_origins() {
    let app = create_router(AppState::new(&test_config(), true));
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/health")
                .header(header::ORIGIN, "https://app.example")
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none(),
        "a foreign origin must not receive a credentialed CORS grant",
    );
}

#[tokio::test]
async fn foreign_origin_preflight_is_not_granted() {
    let app = create_router(AppState::new(&test_config(), true));
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .method(axum::http::Method::OPTIONS)
                .uri("/api/agents")
                .header(header::ORIGIN, "https://app.example")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "x-csrf-token")
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert!(
        response.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none(),
        "preflight must not grant a foreign origin access to protected APIs",
    );
}

#[test]
fn access_token_from_query_decodes_and_ignores_other_params() {
    assert_eq!(
        access_token_from_query("agent_id=a&access_token=ab%2Fcd&root=r").as_deref(),
        Some("ab/cd")
    );
    assert_eq!(access_token_from_query("csrf=nope&foo=bar"), None);
}

#[test]
fn query_param_matches_axum_form_urlencoded_decoding() {
    // `+` → space (www-form-urlencoded), same as serde_urlencoded / axum Query.
    assert_eq!(
        query_param("path=%2Ffoo%2Bbar%2Fbaz", "path").as_deref(),
        Some("/foo+bar/baz")
    );
    assert_eq!(
        query_param("path=/a+b/c", "path").as_deref(),
        Some("/a b/c")
    );
    // Malformed % sequences: form_urlencoded leaves them as literal text.
    assert_eq!(
        query_param("path=%ZZ/x", "path").as_deref(),
        Some("%ZZ/x")
    );
    // Empty values are skipped (no token / no scope field).
    assert_eq!(query_param("access_token=&root=r", "access_token"), None);
}

#[test]
fn csrf_tokens_equal_rejects_mismatch_and_empty() {
    assert!(csrf_tokens_equal(Some("abcd"), Some("abcd")));
    assert!(!csrf_tokens_equal(Some("abcd"), Some("abce")));
    assert!(!csrf_tokens_equal(Some("abc"), Some("abcd")));
    assert!(!csrf_tokens_equal(None, Some("abcd")));
    assert!(!csrf_tokens_equal(Some(""), Some("")));
}

#[tokio::test]
async fn protected_route_rejects_session_without_csrf() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/agents")
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["error"], "csrf_denied");
}

#[tokio::test]
async fn protected_route_accepts_csrf_header() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/agents")
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .header("x-csrf-token", session.csrf_token.clone())
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn protected_route_rejects_csrf_in_query_without_header() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!("/api/agents?csrf={}", session.csrf_token))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn events_accepts_scoped_access_token_without_csrf_header() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let token = "a".repeat(64);
    {
        let now = std::time::Instant::now();
        let tokens = state.inner.read().await.get_access_tokens.clone();
        let mut map = tokens.write().await;
        map.insert(
            token.clone(),
            GetAccessToken {
                session_id: session.session_id.clone(),
                principal_id: session.principal_id.clone(),
                purpose: GetAccessPurpose::Events,
                agent_id: None,
                root: None,
                path: None,
                expires_at: now + GET_ACCESS_TOKEN_TTL_EVENTS,
                requests_served: 0,
            },
        );
    }
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!("/api/events?access_token={token}"))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn protected_route_rejects_wrong_csrf_even_with_valid_session() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/agents")
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .header("x-csrf-token", "0".repeat(session.csrf_token.len()))
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn expired_access_token_does_not_rotate_past_half_life_session() {
    // Regression: claim used to run AFTER refresh. A failed access-token
    // claim on a half-life session retired the cookie id without Set-Cookie.
    use std::time::{SystemTime, UNIX_EPOCH};
    let state = AppState::new(&test_config(), false);
    let session_id = "half-life-sid".to_string();
    let principal_id = "half-life-principal".to_string();
    let csrf = "c".repeat(64);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    {
        let mut inner = state.inner.write().await;
        inner.sessions.sessions_insert_for_test(crate::auth::Session {
            workspace_scope: "scope".into(),
            session_id: session_id.clone(),
            principal_id: principal_id.clone(),
            csrf_token: csrf,
            username: "admin".to_string(),
            permissions: vec!["view_files".to_string()],
            created_at: now.saturating_sub(80),
            expires_at: now + 20,
            ttl_secs: 100,
        });
    }
    let app = create_router(state.clone());
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/events?access_token=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef")
                .header(header::COOKIE, format!("filebox_session_92701c7f={session_id}"))
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let set_cookie = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|v| v.contains("filebox_session_92701c7f="));
    assert!(
        !set_cookie,
        "failed access-token claim must not emit a rotated session cookie"
    );
    let inner = state.inner.read().await;
    assert!(
        inner.sessions.get_session(&session_id).is_some(),
        "original cookie id must still be live (no rotation on failed claim)"
    );
    assert!(inner.sessions.rotation_grace_is_empty_for_test());
}

#[tokio::test]
async fn file_raw_accepts_scoped_access_token_without_csrf_header() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let token = "b".repeat(64);
    {
        let now = std::time::Instant::now();
        let tokens = state.inner.read().await.get_access_tokens.clone();
        let mut map = tokens.write().await;
        map.insert(
            token.clone(),
            GetAccessToken {
                session_id: session.session_id.clone(),
                principal_id: session.principal_id.clone(),
                purpose: GetAccessPurpose::FileRaw,
                agent_id: Some("missing".to_string()),
                root: Some("r".to_string()),
                path: Some("/a.txt".to_string()),
                expires_at: now + GET_ACCESS_TOKEN_TTL_FILE,
                requests_served: 0,
            },
        );
    }
    // No agent → past access-token gate we expect backend_offline, not csrf_denied.
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!(
                    "/api/file/raw?agent_id=missing&root=r&path=/a.txt&access_token={token}"
                ))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_ne!(response.status(), StatusCode::FORBIDDEN);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let text = String::from_utf8_lossy(&body);
    assert!(
        !text.contains("csrf_denied") && !text.contains("access_token_invalid"),
        "file/raw with access_token should pass auth gate: {text}"
    );
}

#[tokio::test]
async fn access_token_mint_and_use_for_events() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let app = create_router(state);
    let mint = app
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method(Method::POST)
                .uri("/api/access-tokens")
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .header("x-csrf-token", session.csrf_token.clone())
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(r#"{"purpose":"events"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mint.status(), StatusCode::OK);
    let mint_body = axum::body::to_bytes(mint.into_body(), usize::MAX)
        .await
        .unwrap();
    let mint_json: serde_json::Value = serde_json::from_slice(&mint_body).unwrap();
    let token = mint_json["token"].as_str().expect("token");
    assert_eq!(token.len(), 64);

    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!("/api/events?access_token={token}"))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn file_raw_access_token_accepts_visible_temp_root() {
    let state = AppState::new(&test_config(), false);
    register_access_token_agent(&state, vec![], Some(access_token_test_temp_root())).await;

    let (status, body) = mint_file_raw_access_token(&state, "agent-temp-copied-file").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["token"].as_str().map(str::len), Some(64));
}

#[tokio::test]
async fn file_raw_access_token_uses_enabled_user_root_that_shadows_temp_root() {
    let state = AppState::new(&test_config(), false);
    register_access_token_agent(
        &state,
        vec![access_token_test_root("agent-temp-copied-file", true)],
        Some(access_token_test_temp_root()),
    )
    .await;

    let (status, body) = mint_file_raw_access_token(&state, "agent-temp-copied-file").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["token"].as_str().map(str::len), Some(64));
}

#[tokio::test]
async fn file_raw_access_token_rejects_disabled_user_root_that_shadows_temp_root() {
    let state = AppState::new(&test_config(), false);
    register_access_token_agent(
        &state,
        vec![access_token_test_root("agent-temp-copied-file", false)],
        Some(access_token_test_temp_root()),
    )
    .await;

    let (status, body) = mint_file_raw_access_token(&state, "agent-temp-copied-file").await;

    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "root_unavailable");
}

#[tokio::test]
async fn file_raw_access_token_rejects_unknown_root() {
    let state = AppState::new(&test_config(), false);
    register_access_token_agent(&state, vec![], Some(access_token_test_temp_root())).await;

    let (status, body) = mint_file_raw_access_token(&state, "unknown").await;

    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "root_unavailable");
}

#[tokio::test]
async fn file_raw_access_token_rejects_temp_name_without_temp_root() {
    let state = AppState::new(&test_config(), false);
    register_access_token_agent(&state, vec![], None).await;

    let (status, body) = mint_file_raw_access_token(&state, "agent-temp-copied-file").await;

    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "root_unavailable");
}

#[tokio::test]
async fn file_access_tokens_allow_seventy_distinct_pdf_views() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let (tx, _rx) = mpsc::channel(256);
    register_preview_agent(&state, tx).await;
    let app = create_router(state.clone());

    for index in 0..70 {
        let response = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method(Method::POST)
                    .uri("/api/access-tokens")
                    .header(
                        header::COOKIE,
                        format!("filebox_session_92701c7f={}", session.session_id),
                    )
                    .header("x-csrf-token", session.csrf_token.clone())
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(axum::body::Body::from(format!(
                        r#"{{"purpose":"file_raw","agent_id":"agent","root":"root","path":"/document-{index}.pdf"}}"#
                    )))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            StatusCode::OK,
            "PDF token mint {index} should not hit a cumulative user quota"
        );
    }

    let tokens = state.inner.read().await.get_access_tokens.clone();
    assert_eq!(tokens.read().await.len(), 70);
}

#[tokio::test]
async fn file_raw_access_token_rejects_wrong_path_scope() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let token = "c".repeat(64);
    {
        let now = std::time::Instant::now();
        let tokens = state.inner.read().await.get_access_tokens.clone();
        let mut map = tokens.write().await;
        map.insert(
            token.clone(),
            GetAccessToken {
                session_id: session.session_id.clone(),
                principal_id: session.principal_id.clone(),
                purpose: GetAccessPurpose::FileRaw,
                agent_id: Some("a".to_string()),
                root: Some("r".to_string()),
                path: Some("/allowed.txt".to_string()),
                expires_at: now + GET_ACCESS_TOKEN_TTL_FILE,
                requests_served: 0,
            },
        );
    }
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!(
                    "/api/file/raw?agent_id=a&root=r&path=/other.txt&access_token={token}"
                ))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["error"], "access_token_invalid");
}

#[tokio::test]
async fn events_access_token_rejected_on_file_raw() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let token = "d".repeat(64);
    {
        let now = std::time::Instant::now();
        let tokens = state.inner.read().await.get_access_tokens.clone();
        let mut map = tokens.write().await;
        map.insert(
            token.clone(),
            GetAccessToken {
                session_id: session.session_id.clone(),
                principal_id: session.principal_id.clone(),
                purpose: GetAccessPurpose::Events,
                agent_id: None,
                root: None,
                path: None,
                expires_at: now + GET_ACCESS_TOKEN_TTL_EVENTS,
                requests_served: 0,
            },
        );
    }
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!(
                    "/api/file/raw?agent_id=a&root=r&path=/a.txt&access_token={token}"
                ))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["error"], "access_token_invalid");
}

#[tokio::test]
async fn file_raw_access_token_does_not_exhaust_on_range_count() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let token = "e".repeat(64);
    {
        let now = std::time::Instant::now();
        let tokens = state.inner.read().await.get_access_tokens.clone();
        let mut map = tokens.write().await;
        map.insert(
            token.clone(),
            GetAccessToken {
                session_id: session.session_id.clone(),
                principal_id: session.principal_id.clone(),
                purpose: GetAccessPurpose::FileRaw,
                agent_id: Some("a".to_string()),
                root: Some("r".to_string()),
                path: Some("/a.txt".to_string()),
                expires_at: now + GET_ACCESS_TOKEN_TTL_FILE,
                requests_served: u32::MAX,
            },
        );
    }
    let app = create_router(state);
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .uri(format!(
                    "/api/file/raw?agent_id=a&root=r&path=/a.txt&access_token={token}"
                ))
                .header(
                    header::COOKIE,
                    format!("filebox_session_92701c7f={}", session.session_id),
                )
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_ne!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_ne!(v["error"], "access_token_exhausted");
}

#[tokio::test]
async fn logout_clears_get_access_tokens_for_session() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = {
        let mut inner = state.inner.write().await;
        inner.sessions.create_session("admin", false)
    };
    let token = "f".repeat(64);
    {
        let now = std::time::Instant::now();
        let tokens = state.inner.read().await.get_access_tokens.clone();
        let mut map = tokens.write().await;
        map.insert(
            token.clone(),
            GetAccessToken {
                session_id: session.session_id.clone(),
                principal_id: session.principal_id.clone(),
                purpose: GetAccessPurpose::Events,
                agent_id: None,
                root: None,
                path: None,
                expires_at: now + GET_ACCESS_TOKEN_TTL_EVENTS,
                requests_served: 0,
            },
        );
    }
    let app = create_router(state.clone());
    let mut req = axum::http::Request::builder()
        .method(Method::POST)
        .uri("/api/session/logout")
        .header(
            header::COOKIE,
            format!("filebox_session_92701c7f={}", session.session_id),
        )
        .header("x-csrf-token", session.csrf_token.clone())
        .body(axum::body::Body::empty())
        .unwrap();
    // logout handler extracts ConnectInfo for audit logging.
    req.extensions_mut().insert(axum::extract::ConnectInfo(
        std::net::SocketAddr::from(([127, 0, 0, 1], 12345)),
    ));
    let logout = app.oneshot(req).await.unwrap();
    assert_eq!(logout.status(), StatusCode::OK);
    let tokens = state.inner.read().await.get_access_tokens.clone();
    let map = tokens.read().await;
    assert!(!map.contains_key(&token));
}

#[test]
fn csrf_cookie_header_sets_secure_host_prefix_in_prod() {
    let header = csrf_cookie_header("abc123", 60, true, "92701c7f");
    let value = header.to_str().unwrap();
    assert!(value.starts_with("__Host-filebox_csrf_92701c7f=abc123"));
    assert!(value.contains("Secure"));
    assert!(value.contains("SameSite=Strict"));
    assert!(value.contains("Path=/"));
    assert!(!value.contains("HttpOnly"));
}

#[test]
fn csrf_cookie_header_omits_secure_in_dev() {
    let header = csrf_cookie_header("abc123", 60, false, "92701c7f");
    let value = header.to_str().unwrap();
    assert!(value.starts_with("filebox_csrf_92701c7f=abc123"));
    assert!(!value.contains("Secure"));
    assert!(!value.contains("HttpOnly"));
}

#[test]
fn cookie_names_use_opaque_suffix_not_port() {
    assert_eq!(session_cookie_name(false, "a1b2c3d4"), "filebox_session_a1b2c3d4");
    assert_eq!(session_cookie_name(true, "a1b2c3d4"), "__Host-filebox_session_a1b2c3d4");
    assert_eq!(csrf_cookie_name(false, "deadbeef"), "filebox_csrf_deadbeef");
    assert_eq!(csrf_cookie_name(true, "deadbeef"), "__Host-filebox_csrf_deadbeef");
    // Port digits must never appear as the suffix itself.
    assert!(!session_cookie_name(false, "a1b2c3d4").contains("3000"));
}

#[test]
fn session_cookie_header_keeps_security_attrs_with_opaque_suffix() {
    let header = session_cookie_header("sid", 3600, true, "a1b2c3d4");
    let value = header.to_str().unwrap();
    assert!(value.starts_with("__Host-filebox_session_a1b2c3d4=sid"));
    assert!(value.contains("HttpOnly"));
    assert!(value.contains("Secure"));
    assert!(value.contains("SameSite=Strict"));
    assert!(value.contains("Path=/"));
    assert!(value.contains("Max-Age=3600"));
    assert!(!value.contains("8443"));
}

#[test]
fn cookie_name_suffix_differs_across_ports_without_exposing_them() {
    let a = crate::state::cookie_name_suffix("fake-hash", 3000);
    let b = crate::state::cookie_name_suffix("fake-hash", 3001);
    assert_ne!(a, b);
    assert_eq!(a.len(), 8);
    assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(!a.contains("3000"));
    assert!(!b.contains("3001"));
    assert_eq!(
        crate::state::cookie_name_suffix("fake-hash", 0),
        "92701c7f"
    );
}

#[test]
fn cookie_name_suffix_differs_across_secrets() {
    let a = crate::state::cookie_name_suffix("secret-a", 3000);
    let b = crate::state::cookie_name_suffix("secret-b", 3000);
    assert_ne!(a, b);
}

#[tokio::test]
async fn workspace_search_requires_session_cookie() {
    // Unauthenticated callers must not reach the search proxy — even with a
    // well-formed body and a known-looking agent id.
    let app = create_router(AppState::new(&test_config(), true));
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .method(Method::POST)
                .uri("/api/agents/any-agent/workspace-search")
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(
                    r#"{"mode":"content","root":"r","path":"/","query":"x"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["error"], "unauthorized");
}

#[tokio::test]
async fn workspace_search_rejects_invalid_session_cookie() {
    let app = create_router(AppState::new(&test_config(), true));
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .method(Method::POST)
                .uri("/api/agents/any-agent/workspace-search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, "filebox_session_92701c7f=forged-session-id")
                .body(axum::body::Body::from(
                    r#"{"mode":"find","root":"r","path":"/","query":""}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["error"], "session_expired");
}

#[tokio::test]
async fn cancel_requires_session_cookie() {
    let app = create_router(AppState::new(&test_config(), true));
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .method(Method::POST)
                .uri("/api/cancel")
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(
                    r#"{"agent_id":"any-agent","req_id":"req_1"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["error"], "unauthorized");
}

#[tokio::test]
async fn patch_root_rejects_pin_against_legacy_agent() {
    // P1 capability gate: a legacy agent (no pinned_folders capability)
    // would silently drop pin data and reply "applied", fooling the hub +
    // UI into thinking pins persisted. patch_root must reject any pin-touching
    // PATCH against such an agent with 400 unsupported_feature instead. We
    // register an agent with Capabilities::default() (pinned_folders=false)
    // and assert a pin_add returns the gated error.
    let state = AppState::new(&test_config(), true);
    {
        let (tx, _rx) = mpsc::channel::<HubMessage>(256);
        let mut inner = state.inner.write().await;
        inner.agents.register(
            "legacy-agent".to_string(),
            "Legacy".to_string(),
            tx,
            Arc::new(Notify::new()),
            1,
            vec![RootConfig {
                name: "demo".to_string(),
                path: "/tmp".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
        0,
        vec![],
        Capabilities::default(), // pinned_folders = false
        None,
        );
    }

    let response = patch_root_handler(
        State(state.clone()),
        test_session(),
        Path(("legacy-agent".to_string(), "demo".to_string())),
        Json(PatchRootRequest {
            enabled: None,
            name: None,
            path: None,
            pinned_folders: None,
            pin_add: Some("/sub".to_string()),
            pin_remove: None,
        }),
    )
    .await;

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["error"], "unsupported_feature");
}

#[tokio::test]
async fn patch_root_rejects_unpin_all_against_legacy_agent() {
    // Same gate, but for a non-empty pinned_folders array (replace-whole-
    // array mode). An explicit `[]` (unpin-all) is treated as a no-op
    // success against a legacy agent (there's nothing to lose), so only a
    // NON-empty array triggers the gate.
    let state = AppState::new(&test_config(), true);
    {
        let (tx, _rx) = mpsc::channel::<HubMessage>(256);
        let mut inner = state.inner.write().await;
        inner.agents.register(
            "legacy-agent".to_string(),
            "Legacy".to_string(),
            tx,
            Arc::new(Notify::new()),
            1,
            vec![RootConfig {
                name: "demo".to_string(),
                path: "/tmp".to_string(),
                enabled: true,
                pinned_folders: vec![],
            }],
        0,
        vec![],
        Capabilities::default(),
        None,
        );
    }

    // Non-empty array → rejected (legacy agent can't persist these).
    let response = patch_root_handler(
        State(state.clone()),
        test_session(),
        Path(("legacy-agent".to_string(), "demo".to_string())),
        Json(PatchRootRequest {
            enabled: None,
            name: None,
            path: None,
            pinned_folders: Some(vec!["/a".to_string(), "/b".to_string()]),
            pin_add: None,
            pin_remove: None,
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[test]
fn preview_file_path_normalizes_without_allowing_escape() {
    assert_eq!(
        normalize_preview_file_path("/reports/run1/./index.HTML"),
        Some("reports/run1/index.HTML".to_string())
    );
    assert!(normalize_preview_file_path("../secret.html").is_none());
    assert!(normalize_preview_file_path("reports\\secret.html").is_none());
}

#[test]
fn preview_base_path_uses_html_parent_directory() {
    assert_eq!(preview_base_path("reports/run1/index.html"), "reports/run1");
    assert_eq!(preview_base_path("index.html"), "");
}

#[tokio::test]
async fn preview_session_create_requires_agent_stat_success() {
    let state = AppState::new(&test_config(), true);
    let (tx, mut rx) = mpsc::channel::<HubMessage>(256);
    let state_for_agent = state.clone();
    let agent_handle = tokio::spawn(async move {
        if let Some(HubMessage::FsStatRequest { req_id, .. }) = rx.recv().await {
            let response = AgentMessage::FsStatResponse {
                req_id: req_id.clone(),
                stat: None,
                error: Some("missing".to_string()),
            };
            send_agent_value(&state_for_agent, &req_id, serde_json::to_value(response).unwrap()).await;
        }
    });
    register_preview_agent(&state, tx).await;

    let response = preview_session_create_handler(
        State(state.clone()),
        test_session(),
        HeaderMap::new(),
        Json(PreviewSessionCreateRequest {
            agent_id: "agent".to_string(),
            root: "root".to_string(),
            path: "missing.html".to_string(),
        }),
    )
    .await;

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let preview_sessions = state.inner.read().await.preview_sessions.clone();
    assert!(preview_sessions.read().await.is_empty());

    agent_handle.abort();
}

#[tokio::test]
async fn cached_preview_rechecks_readability_on_the_same_registration_and_root() {
    for (case, expected) in [
        ("ordinary_stat", StatusCode::OK),
        ("readable", StatusCode::OK),
        ("denied", StatusCode::FORBIDDEN),
        ("offline", StatusCode::SERVICE_UNAVAILABLE),
        ("replaced", StatusCode::SERVICE_UNAVAILABLE),
        ("remapped", StatusCode::NOT_FOUND),
        ("malformed", StatusCode::BAD_REQUEST),
    ] {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel(4);
        register_preview_agent(&state, tx).await;
        let request = tokio::spawn(fs_proxy::fs_stat_handler(
            State(state.clone()), test_session(), axum::extract::Query(fs_proxy::FsStatParams {
                agent_id: "agent".into(), root: "root".into(), path: "notes.md".into(),
                verify_read: case != "ordinary_stat",
            }),
        ));
        let Some(HubMessage::FsStatRequest { req_id, path, .. }) = rx.recv().await else {
            panic!("expected stat");
        };
        send_agent_value(&state, &req_id, serde_json::json!({ "stat": html_file_stat(&path) })).await;
        if case != "ordinary_stat" {
            let Some(HubMessage::FileReadRequest {
                req_id, root, path, offset: 0, length: Some(0), binary: false,
            }) = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv()).await.unwrap() else {
                panic!("expected a zero-byte open");
            };
            assert_eq!((root.as_str(), path.as_str()), ("root", "notes.md"));
            let mut reply = serde_json::json!({ "type": "file_chunk", "offset": 0, "data": [], "done": false });
            match case {
                "denied" => reply["error"] = "Failed to open path safely: Permission denied (os error 13)".into(),
                "offline" => reply = crate::state::agent_disconnect_pending_error(),
                "remapped" => state.inner.write().await.agents.get_mut("agent").unwrap().roots[0].path = "/new".into(),
                "replaced" => register_preview_agent(&state, mpsc::channel(4).0).await,
                "malformed" => reply = serde_json::json!({}),
                _ => {}
            }
            send_agent_value(&state, &req_id, reply).await;
        }
        let response = tokio::time::timeout(std::time::Duration::from_secs(2), request).await.unwrap().unwrap();
        assert_eq!(response.status(), expected, "{case}");
        let bytes = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["read_verified"] == true, case == "readable", "{case}");
        assert!(rx.try_recv().is_err());
        assert!(state.inner.read().await.pending_responses.read().await.is_empty());
    }
}

#[tokio::test]
async fn preview_disconnect_or_replacement_during_probes_is_retryable_and_issues_no_token() {
    for phase in ["stat", "read", "replacement"] {
        let state = AppState::new(&test_config(), true);
        let (tx, mut rx) = mpsc::channel(4);
        register_preview_agent(&state, tx).await;
        let connection = state.inner.read().await.agents.get("agent").unwrap().connection_id;
        let request = tokio::spawn(preview_session_create_handler(
            State(state.clone()), test_session(), HeaderMap::new(),
            Json(PreviewSessionCreateRequest {
                agent_id: "agent".into(), root: "root".into(), path: "report.html".into(),
            }),
        ));
        let Some(HubMessage::FsStatRequest { req_id, path, .. }) = rx.recv().await else {
            panic!("expected stat");
        };
        if phase == "stat" {
            assert_eq!(state.fail_pending_for_connection("agent", connection).await, 1);
        } else {
            send_agent_value(&state, &req_id, serde_json::json!({ "stat": html_file_stat(&path) })).await;
            let Some(HubMessage::FileReadRequest { req_id, length: Some(0), .. }) = rx.recv().await else {
                panic!("expected read probe");
            };
            if phase == "read" {
                assert_eq!(state.fail_pending_for_connection("agent", connection).await, 1);
            } else {
                // A successful response can already be queued when the
                // replacement registers, before the handler resumes.
                let (replacement, _rx) = mpsc::channel(4);
                register_preview_agent(&state, replacement).await;
                send_agent_value(&state, &req_id, serde_json::json!({
                    "type": "file_chunk", "offset": 0, "done": true, "data": [],
                })).await;
            }
        }
        let response = request.await.unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body, crate::state::agent_disconnect_pending_error());
        assert!(state.inner.read().await.preview_sessions.read().await.is_empty());
        assert!(rx.try_recv().is_err());
    }
}

#[tokio::test]
async fn preview_session_create_verifies_read_before_issuing_token() {
    let state = AppState::new(&test_config(), true);
    let (tx, mut rx) = mpsc::channel::<HubMessage>(256);
    let state_for_agent = state.clone();
    let agent_handle = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            match msg {
                HubMessage::FsStatRequest { req_id, path, .. } => {
                    let response = AgentMessage::FsStatResponse {
                        req_id: req_id.clone(),
                        stat: Some(html_file_stat(&path)),
                        error: None,
                    };
                    send_agent_value(&state_for_agent, &req_id, serde_json::to_value(response).unwrap()).await;
                }
                HubMessage::FileReadRequest { req_id, length, .. } => {
                    assert_eq!(length, Some(0));
                    let response = AgentMessage::FileChunk {
                        req_id: req_id.clone(),
                        offset: 0,
                        data: vec![],
                        done: true,
                        error: None,
                        file_size: None,
                        modified: None,
                    };
                    send_agent_value(&state_for_agent, &req_id, serde_json::to_value(response).unwrap()).await;
                    break;
                }
                _ => {}
            }
        }
    });
    register_preview_agent(&state, tx).await;

    let response = preview_session_create_handler(
        State(state.clone()),
        test_session(),
        HeaderMap::new(),
        Json(PreviewSessionCreateRequest {
            agent_id: "agent".to_string(),
            root: "root".to_string(),
            path: "reports/run 1/index.html".to_string(),
        }),
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let body = String::from_utf8(bytes.to_vec()).unwrap();
    assert!(body.contains("/api/preview/"), "body: {}", body);
    assert!(body.contains("/reports/run%201/"), "body: {}", body);
    let preview_sessions = state.inner.read().await.preview_sessions.clone();
    let previews = preview_sessions.read().await;
    assert_eq!(previews.len(), 1);
    assert_eq!(previews.values().next().unwrap().base_path, "reports/run 1");

    agent_handle.abort();
}

#[test]
fn preview_session_only_accepts_html_extensions() {
    assert!(preview_doc::is_html_path("report.HTML"));
    assert!(preview_doc::is_html_path("report.htm"));
    assert!(!preview_doc::is_html_path("report.md"));
    assert!(!preview_doc::is_html_path("report"));
    assert!(preview_doc::is_preview_document_path("analysis.ipynb"));
    assert!(!preview_doc::is_preview_document_path("report.md"));
}

#[test]
fn preview_pruning_is_global_memory_bound_not_user_activity_quota() {
    let base = std::time::Instant::now();
    let mut previews = std::collections::HashMap::new();
    for i in 0..(PREVIEW_SESSION_MAX_TOTAL + 5) {
        previews.insert(
            format!("s1-{}", i),
            test_preview("s1", base + std::time::Duration::from_millis(i as u64)),
        );
    }

    prune_preview_sessions_for_insert(&mut previews);

    assert_eq!(previews.len(), PREVIEW_SESSION_MAX_TOTAL - 1);
    assert!(previews.contains_key(&format!("s1-{}", PREVIEW_SESSION_MAX_TOTAL + 4)));
    assert!(!previews.contains_key("s1-0"));
}

#[tokio::test]
async fn abandoned_resource_waiter_keeps_accepted_intent_for_replay() {
    let state = AppState::new(&test_config(), false);
    let (agent_tx, mut agent_rx) = mpsc::channel(8);
    register_preview_agent(&state, agent_tx).await;
    let desired = DesiredResources { roots: vec![RootConfig {
        name: "new-root".into(), path: "/new-root".into(), enabled: true, pinned_folders: vec![],
    }] };
    let task = tokio::spawn(apply_desired_state(state.clone(), "agent".into(), desired.clone(), "principal".into()));
    let req_id = match tokio::time::timeout(std::time::Duration::from_secs(1), agent_rx.recv()).await.unwrap().unwrap() {
        HubMessage::ResourcesSetDesired { req_id, roots, .. } => { assert_eq!(roots, desired.roots); req_id }
        other => panic!("unexpected request {other:?}"),
    };
    task.abort();
    let _ = task.await;
    tokio::time::timeout(std::time::Duration::from_secs(1), async {
        while state.inner.read().await.pending_responses.read().await.contains_key(&req_id) { tokio::task::yield_now().await; }
    }).await.unwrap();
    let inner = state.inner.read().await;
    let agent = inner.agents.get("agent").unwrap();
    assert_eq!(agent.pending_update.as_ref().unwrap().roots, desired.roots);
    assert_eq!(agent.pending_resource_request.as_deref(), Some(req_id.as_str()));
    assert_eq!(agent.roots[0].name, "root", "last good applied roots must survive a dropped waiter");
    assert!(agent_rx.try_recv().is_err(), "accepted configuration changes must not be cancelled with a dropped HTTP waiter");
}

#[tokio::test]
async fn only_the_serialized_refresh_endpoint_can_rotate_session_cookies() {
    let state = AppState::new(&test_config(), false);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let csrf = "a".repeat(64);
    state.inner.write().await.sessions.sessions_insert_for_test(crate::auth::Session {
        workspace_scope: "scope".into(),
        session_id: "old".into(), principal_id: "principal".into(), csrf_token: csrf.clone(),
        username: "admin".into(), permissions: vec![], created_at: now - 80,
        expires_at: now + 20, ttl_secs: 100,
    });
    let app = create_router(state.clone());
    for (path, method, renew) in [
        ("/api/agents", "GET", false),
        ("/api/session/refresh", "POST", true),
        ("/api/agents", "GET", false), // A grace alias cannot rewrite cookies either.
    ] {
        let response = app.clone().oneshot(axum::http::Request::builder().method(method).uri(path)
            .header(header::COOKIE, "filebox_session_92701c7f=old")
            .header("x-csrf-token", &csrf).body(axum::body::Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers().get_all(header::SET_COOKIE).iter().count(), if renew { 2 } else { 0 });
        if !renew {
            assert_eq!(response.headers()["x-filebox-session-renew"], "1");
            assert_eq!(response.headers()["x-filebox-workspace-scope"], "scope");
        } else {
            assert!(!response.headers().contains_key("x-filebox-workspace-scope"));
        }
    }
}

#[test]
fn json_value_rejects_rawvalue_depth_bypass_payload() {
    // RUSTSEC-2026-0650: serde_json 1.0.150 could bypass its nesting depth
    // limit via $serde_json::private::RawValue and overflow the stack while
    // parsing a Value. The patched parser must reject this payload.
    let mut nested = "1".to_string();
    for _ in 0..400 {
        let text = format!("{}{}{}", "[".repeat(120), nested, "]".repeat(120))
            .replace('\\', "\\u005c")
            .replace('"', "\\u0022");
        nested = format!("{{\"$serde_json::private::RawValue\":\"{text}\"}}");
    }
    assert!(serde_json::from_str::<serde_json::Value>(&nested).is_err());
}

#[tokio::test]
async fn switchboard_requires_auth_csrf_and_a_capable_online_agent() {
    let state = AppState::new(&test_config(), false);
    let (tx, mut rx) = mpsc::channel(8);
    register_preview_agent(&state, tx).await;
    let (session, _) = state.inner.write().await.sessions.create_session("admin", false);
    let app = create_router(state.clone());
    for (auth, csrf, expected) in [
        (false, false, StatusCode::UNAUTHORIZED),
        (true, false, StatusCode::FORBIDDEN),
        (true, true, StatusCode::BAD_REQUEST),
    ] {
        let mut req = axum::http::Request::builder().method(Method::POST)
            .uri("/api/agents/agent/switchboard").header(header::CONTENT_TYPE, "application/json");
        if auth {
            req = req.header(header::COOKIE, format!("filebox_session_92701c7f={}", session.session_id));
        }
        if csrf { req = req.header("x-csrf-token", &session.csrf_token); }
        let body = r#"{"revision":0,"action":{"kind":"reserve","port":8000}}"#;
        let response = app.clone().oneshot(req.body(axum::body::Body::from(body)).unwrap()).await.unwrap();
        assert_eq!(response.status(), expected);
    }
    {
        let mut inner = state.inner.write().await;
        let agent = inner.agents.get_mut("agent").unwrap();
        agent.capabilities.switchboard = true;
        agent.status = crate::agent_registry::AgentStatus::Offline;
    }
    let response = switchboard::status(State(state.clone()), Path("agent".into()), test_session()).await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(rx.try_recv().is_err());
    assert!(state.inner.read().await.pending_responses.read().await.is_empty());
}

#[tokio::test]
async fn switchboard_relays_only_the_requested_change_and_surfaces_agent_rejection() {
    use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardUpdate};
    let state = AppState::new(&test_config(), false);
    let (tx, mut rx) = mpsc::channel(8);
    register_preview_agent(&state, tx).await;
    state.inner.write().await.agents.get_mut("agent").unwrap().capabilities.switchboard = true;
    let request = SwitchboardUpdate {
        revision: 3, action: SwitchboardAction::Connect { port: 9000, target: 9090 },
    };
    let waiter = tokio::spawn(switchboard::update(State(state.clone()), Path("agent".into()), test_session(), Json(request)));
    let HubMessage::SwitchboardRequest { req_id, update: Some(update) } = rx.recv().await.unwrap()
        else { panic!("expected switchboard request"); };
    assert_eq!(update.revision, 3);
    assert!(matches!(update.action, SwitchboardAction::Connect { port: 9000, target: 9090 }));
    send_agent_value(&state, &req_id, serde_json::json!({
        "type": "switchboard_response", "req_id": req_id, "error": "Outlet no longer exists.",
    })).await;
    let response = waiter.await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    let bytes = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["message"], "Outlet no longer exists.");
    let inner = state.inner.read().await;
    assert!(inner.pending_responses.read().await.is_empty());
    assert!(inner.agents.get("agent").unwrap().forwards.is_empty());
}

#[tokio::test]
async fn activity_is_protected_and_groups_tabs_without_exposing_credentials() {
    let state = AppState::new(&test_config(), false);
    let (session, _) = state.inner.write().await.sessions.create_session("admin", false);
    let router = create_router(state.clone());
    let request = |auth: bool, hours: i32| {
        let mut req = axum::http::Request::builder().uri(format!("/api/hub/activity?hours={hours}"));
        if auth {
            req = req.header(header::COOKIE, format!("filebox_session_{}={}", state.cookie_suffix, session.session_id))
                .header("x-csrf-token", &session.csrf_token)
                .header(header::USER_AGENT, "Mozilla/5.0 (iPhone) Version/18 Mobile Safari/605");
        }
        req.body(axum::body::Body::empty()).unwrap()
    };
    assert_eq!(router.clone().oneshot(request(false, 24)).await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(router.clone().oneshot(request(true, 9)).await.unwrap().status(), StatusCode::BAD_REQUEST);
    let mut first = state.activity.tab(&session.principal_id);
    let _other = state.activity.tab(&session.principal_id).unwrap();
    for count in [2, 1] {
        let response = router.clone().oneshot(request(true, 6)).await.unwrap();
        assert_eq!(response.headers()[header::CACHE_CONTROL], "private, no-store");
        let body = axum::body::to_bytes(response.into_body(), 100_000).await.unwrap();
        let data: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(data["buckets"].as_array().unwrap().len(), 72);
        assert_eq!(data["browsers"].as_array().unwrap().len(), 1);
        assert_eq!(data["browsers"][0]["browser"], "Safari");
        assert_eq!(data["browsers"][0]["tabs"], count);
        assert_eq!(data["browsers"][0]["current"], true);
        for secret in [&session.principal_id, &session.session_id, &session.csrf_token] {
            assert!(!std::str::from_utf8(&body).unwrap().contains(secret));
        }
        if count == 2 { drop(first.take()); }
    }
}
