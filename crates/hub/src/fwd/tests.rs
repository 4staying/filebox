use super::*;
use filebox_protocol::{forwards::ForwardConfig, resources::Capabilities};
use axum::{extract::ws::WebSocketUpgrade, http::header, routing::get};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use base64::Engine;
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicUsize, Ordering};

#[path = "../../../agent/src/tunnel.rs"]
mod agent_tunnel;

#[test]
fn tunnel_refusals_are_generation_bound_and_preserve_the_untrusted_status() {
    for (code, expected) in [("port_not_trusted", StatusCode::FORBIDDEN), ("connect_failed", StatusCode::BAD_GATEWAY)] {
        let store = TunnelStore::default();
        let (tx, mut rx) = oneshot::channel();
        store.tickets.lock().unwrap().insert("ticket".into(), Ticket {
            agent: "agent".into(), generation: 3, expires: Instant::now() + Duration::from_secs(10), port: 9001, tx,
        });
        assert_eq!(store.fail("ticket", "other", 3, code), None);
        assert_eq!(store.fail("ticket", "agent", 2, code), None);
        assert_eq!(store.fail("ticket", "agent", 3, code), Some(9001));
        assert!(matches!(rx.try_recv(), Ok(Err(status)) if status == expected));
        assert_eq!(store.fail("ticket", "agent", 3, code), None);
    }
}

#[test]
fn tickets_are_single_use_expiring_and_generation_bound() {
    let store = TunnelStore::default();
    let (tx, _rx) = oneshot::channel();
    store.tickets.lock().unwrap().insert("secret".into(), Ticket {
        agent: "agent".into(), generation: 3, expires: Instant::now() + Duration::from_secs(10), port: 9001, tx,
    });
    assert!(store.take("secret", "other", 3).is_none());
    assert!(store.take("secret", "agent", 2).is_none());
    assert!(store.take("secret", "agent", 3).is_some());
    assert!(store.take("secret", "agent", 3).is_none());
    let (tx, _rx) = oneshot::channel();
    store.tickets.lock().unwrap().insert("expired".into(), Ticket {
        agent: "agent".into(), generation: 3, expires: Instant::now() - Duration::from_secs(1), port: 9001, tx,
    });
    assert!(store.take("expired", "agent", 3).is_none());
    let cancel = CancellationToken::new();
    store.generations.lock().unwrap().insert(("agent".into(), 3), Generation { cancel: cancel.clone(), ..Generation::default() });
    store.disconnect("agent", 2);
    assert!(!cancel.is_cancelled());
    store.disconnect("agent", 3);
    assert!(cancel.is_cancelled());
    assert!(store.tickets.lock().unwrap().is_empty());
}

struct Harness { hub: String, port: u16, cookie: String, state: AppState, principal: String, csrf: String, hits: Arc<AtomicUsize>, tasks: Vec<tokio::task::JoinHandle<()>> }
impl Drop for Harness { fn drop(&mut self) { for task in &self.tasks { task.abort(); } } }

async fn harness() -> Harness {
    let local = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = local.local_addr().unwrap().port();
    let hits = Arc::new(AtomicUsize::new(0));
    let upstream_hits = hits.clone();
    let local_app = Router::new().route("/", get(|headers: HeaderMap| async move {
        assert!(headers["x-forwarded-prefix"].to_str().unwrap().starts_with("/_fwd/agent/"));
        assert!(headers[header::HOST].to_str().unwrap().starts_with("127.0.0.1:"));
        assert!(!headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).unwrap_or_default().contains("filebox_session"));
        axum::response::Html("<!doctype html><head><title>Forward test</title><link rel=manifest href='/manifest.json?v=1&amp;name=Demo'></head><body>local service</body>")
    })).route("/socket", get(|ws: WebSocketUpgrade| async move { ws.on_upgrade(|mut socket| async move {
        while let Some(Ok(message)) = socket.recv().await { if socket.send(message).await.is_err() { break; } }
    }) }))
        .route("/echo", axum::routing::post(|bytes: axum::body::Bytes| async move { bytes }))
        .route("/authority", axum::routing::post(|headers: HeaderMap| async move {
            ([(header::LOCATION, "https://hub.test:8983/next")], headers[header::HOST].to_str().unwrap().to_string())
        }).get(|headers: HeaderMap, uri: axum::http::Uri| async move {
            axum::Json(serde_json::json!({"host":headers[header::HOST].to_str().unwrap(), "uri":uri.to_string()}))
        }))
        .route("/authority-html", get(|| async { axum::response::Html("<head><base href='https://hub.test:8983/app/'></head>") }))
        .route("/local-headers", axum::routing::any(|headers: HeaderMap| async move {
            axum::Json(serde_json::json!({"host":headers[header::HOST].to_str().unwrap(), "origin":headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()), "referer":headers.get(header::REFERER).and_then(|v| v.to_str().ok())}))
        }))
        .route("/authority-socket", get(|headers: HeaderMap, ws: WebSocketUpgrade| async move {
            ws.on_upgrade(move |mut socket| async move {
                socket.send(axum::extract::ws::Message::Text(headers[header::HOST].to_str().unwrap().to_string().into())).await.unwrap();
            })
        }))
        .route("/large", get(|| async { axum::response::Html(format!("<head>{}", "x".repeat(8 * 1024 * 1024))) }))
        .route("/large-close", get(|| async { ([(header::CONNECTION, "close")], axum::response::Html(format!("<head>{}", "x".repeat(8 * 1024 * 1024)))) }))
        .route("/bad", get(|| async { (StatusCode::INTERNAL_SERVER_ERROR, "failed") }))
        .route("/manifest.json", get(|uri: axum::http::Uri| async move { axum::Json(serde_json::json!({"name":"fixture", "upstream_uri":uri.to_string()})) }))
        .route("/broken", get(|| async {
            let stream = async_stream::stream! {
                yield Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"partial"));
                tokio::time::sleep(Duration::from_millis(10)).await;
                yield Err(std::io::Error::other("upstream failed"));
            };
            axum::body::Body::from_stream(stream)
        }))
        .route("/_fwd/{agent}/{port}/socket", get(|ws: WebSocketUpgrade| async move { ws.on_upgrade(|mut socket| async move {
            while let Some(Ok(message)) = socket.recv().await { if socket.send(message).await.is_err() { break; } }
        }) }))
        .route("/_fwd/{agent}/{port}/app", axum::routing::any(|uri: axum::http::Uri| async move { uri.to_string() }))
        .route("/api/events", get(|uri: axum::http::Uri, headers: HeaderMap| async move {
            let stream = async_stream::stream! {
                let cursor = headers["last-event-id"].to_str().unwrap();
                yield Ok::<_, std::io::Error>(format!("data: {uri} from {cursor}\n\n"));
                tokio::time::sleep(Duration::from_millis(30)).await;
                yield Ok("id: 43\ndata: next\n\n".to_string());
                std::future::pending::<()>().await;
            };
            ([("content-type", "text/event-stream; charset=UTF-8"), ("x-accel-buffering", "yes")], axum::body::Body::from_stream(stream))
        }))
        .route("/events", get(|| async {
            let stream = async_stream::stream! {
                yield Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"data: first\n\n"));
                std::future::pending::<()>().await;
            };
            ([(header::CONTENT_TYPE, "text/event-stream")], axum::body::Body::from_stream(stream))
        }))
        .layer(axum::extract::DefaultBodyLimit::disable())
        .layer(axum::middleware::from_fn(move |request: axum::extract::Request, next: axum::middleware::Next| {
            upstream_hits.fetch_add(1, Ordering::SeqCst);
            assert_eq!(request.headers()[header::HOST], format!("127.0.0.1:{port}"));
            if let Some(origin) = request.headers().get(header::ORIGIN) { assert_eq!(origin, &format!("http://127.0.0.1:{port}")); }
            async move { next.run(request).await }
        }));
    let local_task = tokio::spawn(async move { axum::serve(local, local_app).await.unwrap(); });
    let state = AppState::new(&crate::config::HubConfig {
        listen_addr: "127.0.0.1:0".parse().unwrap(), agent_token_hash: "fake".into(), users: vec![],
        connection_mode: crate::config::ConnectionMode::Direct, ssh_hosts: vec![],
    }, false);
    let (session, _) = state.inner.write().await.sessions.create_session("admin", false);
    let cookie = format!("{}={}", crate::routes::middleware::session_cookie_name(false, &state.cookie_suffix), session.session_id);
    let (tx, mut rx) = tokio::sync::mpsc::channel(64);
    {
        let mut inner = state.inner.write().await;
        inner.agents.register("agent".into(), "mock".into(), tx, Arc::new(tokio::sync::Notify::new()), 0, vec![], 0, vec![], Capabilities { port_forward: true, ..Default::default() }, None);
        inner.agents.get_mut("agent").unwrap().forwards = vec![ForwardConfig { port, name: "local".into(), keep_prefix: false, trusted: true }];
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let hub_state = state.clone();
    let hub_task = tokio::spawn(async move { axum::serve(listener, crate::routes::create_router(hub_state).into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap(); });
    let agent_task = tokio::spawn(async move {
        let mut tunnels = tokio::task::JoinSet::new();
        while let Some(message) = rx.recv().await {
            if let HubMessage::TunnelOpen { ticket, port, compression } = message {
                tunnels.spawn(agent_tunnel::run(format!("ws://{address}/ws/agent-data"), "agent".into(), ticket, port, compression, |_| {}));
            }
        }
    });
    Harness { hub: format!("http://{address}"), port, cookie, state, principal: session.principal_id, csrf: session.csrf_token, hits, tasks: vec![local_task, hub_task, agent_task] }
}

#[path = "transport_tests.rs"]
mod transport_tests;

#[tokio::test]
async fn untrusted_saved_and_legacy_forwards_return_403_even_with_a_pooled_connection() {
    let harness = harness().await;
    let client = reqwest::Client::new();
    let url = format!("{}/_fwd/agent/{}/", harness.hub, harness.port);
    let response = client.get(&url).header(header::COOKIE, &harness.cookie).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    response.bytes().await.unwrap();
    let hits = harness.hits.load(Ordering::SeqCst);
    for legacy in [false, true] {
        let forward = if legacy {
            serde_json::from_value::<ForwardConfig>(serde_json::json!({"port": harness.port, "name": "legacy"})).unwrap()
        } else {
            ForwardConfig { port: harness.port, name: "saved".into(), keep_prefix: false, trusted: false }
        };
        harness.state.inner.write().await.agents.get_mut("agent").unwrap().forwards = vec![forward];
        let response = client.get(&url).header(header::COOKIE, &harness.cookie).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(response.text().await.unwrap().contains("Port not trusted by agent"));
        let mut request = url.replacen("http", "ws", 1).into_client_request().unwrap();
        request.headers_mut().insert(header::COOKIE, harness.cookie.parse().unwrap());
        request.headers_mut().insert(header::ORIGIN, harness.hub.parse().unwrap());
        match tokio_tungstenite::connect_async(request).await {
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => assert_eq!(response.status(), StatusCode::FORBIDDEN),
            other => panic!("expected forbidden WebSocket: {other:?}"),
        }
        assert_eq!(harness.hits.load(Ordering::SeqCst), hits);
    }
}

#[tokio::test]
async fn mock_agent_http_reaches_real_tcp_server_and_injects_html() {
    let harness = harness().await;
    let response = reqwest::Client::new().get(format!("{}/_fwd/agent/{}/", harness.hub, harness.port))
        .header(header::COOKIE, &harness.cookie).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers().get("x-frame-options").is_none());
    assert!(response.headers().get(header::CONTENT_SECURITY_POLICY).is_none());
    assert_eq!(response.headers()[header::REFERRER_POLICY], "same-origin");
    let body = response.text().await.unwrap();
    assert!(body.contains("<head><script>(() =>"));
    assert!(body.contains("local service"));
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let base = format!("{}/_fwd/agent/{}", harness.hub, harness.port);
    assert_eq!(client.get(format!("{base}/")).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(client.get(format!("{base}/")).header(header::ACCEPT, "text/html").send().await.unwrap().status(), StatusCode::SEE_OTHER);
    let slash = client.get(&base).header(header::COOKIE, &harness.cookie).send().await.unwrap();
    assert_eq!(slash.status(), StatusCode::PERMANENT_REDIRECT);
    assert_eq!(slash.headers()[header::LOCATION], format!("/_fwd/agent/{}/", harness.port));
    assert_eq!(client.get(format!("{}/_fwd/agent/1/", harness.hub)).header(header::COOKIE, &harness.cookie).send().await.unwrap().status(), StatusCode::NOT_FOUND);
    let missing_doc = client.get(format!("{}/_fwd/agent/1/", harness.hub))
        .header(header::COOKIE, &harness.cookie)
        .header(header::ACCEPT, "text/html")
        .send().await.unwrap();
    assert_eq!(missing_doc.status(), StatusCode::NOT_FOUND);
    let missing_html = missing_doc.text().await.unwrap();
    assert!(missing_html.contains("Back to filebox"));
    assert!(missing_html.contains("referrerpolicy=\"no-referrer\""));
    assert_eq!(client.post(format!("{base}/echo")).header(header::COOKIE, &harness.cookie).header("sec-fetch-site", "cross-site").send().await.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(client.get(format!("{base}/")).header(header::COOKIE, &harness.cookie).header("sec-fetch-dest", "serviceworker").send().await.unwrap().status(), StatusCode::FORBIDDEN);
    let payload = vec![b'x'; 2 * 1024 * 1024];
    let response = client.post(format!("{base}/echo")).header(header::COOKIE, &harness.cookie).header("sec-fetch-site", "same-origin").body(payload.clone()).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.bytes().await.unwrap().as_ref(), payload);
    let response = client.get(format!("{base}/large")).header(header::COOKIE, &harness.cookie).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response.text().await.unwrap();
    assert_eq!(body.len(), 8 * 1024 * 1024 + 6 + super::rewrite::SHIM.len() + 17);
    assert!(body.contains("__fileboxForwardShim"));
}

#[tokio::test]
async fn cold_document_bounces_before_upstream_then_recovers_host_and_preserves_query() {
    let harness = harness().await;
    let path = format!("/_fwd/agent/{}/authority?token=private%3Cvalue%3E&x=a%2Fb", harness.port);
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let url = format!("{}{path}", harness.hub);
    let response = client.get(&url).header(header::HOST, "hub.test").header("sec-fetch-dest", "document").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
    let location = response.headers()[header::LOCATION].to_str().unwrap();
    assert_eq!(url::form_urlencoded::parse(location.trim_start_matches("/?").as_bytes()).next().unwrap().1, path);
    for dest in [Some("document"), Some("iframe"), None] {
        let mut request = client.get(&url).header(header::HOST, "hub.test").header(header::COOKIE, &harness.cookie)
            .header("x-forwarded-proto", "https").header(header::ACCEPT, "text/html");
        if let Some(dest) = dest { request = request.header("sec-fetch-dest", dest); }
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(response.headers()[header::REFERRER_POLICY], "same-origin");
        let csp = response.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap().to_string();
        let html = response.text().await.unwrap();
        let script = html.split("<script>").nth(1).unwrap().split("</script>").next().unwrap();
        assert_eq!(script, "location.replace(location.href)");
        let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(script.as_bytes()));
        assert_eq!(csp, format!("default-src 'none'; script-src 'sha256-{hash}'; base-uri 'none'; frame-ancestors 'self'"));
        assert!(html.contains("<noscript><a href=\"\">Continue</a></noscript>"));
        assert!(!html.contains("token") && !html.contains("private") && !html.contains("hub.test"));
        assert_eq!(harness.hits.load(Ordering::SeqCst), 0);
    }
    let response = client.get(&url).header(header::HOST, "hub.test").header(header::COOKIE, &harness.cookie)
        .header("sec-fetch-dest", "document").header("x-forwarded-proto", "https")
        .header(header::REFERER, format!("https://hub.test:8983{path}")).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["host"], format!("127.0.0.1:{}", harness.port));
    assert_eq!(body["uri"], "/authority?token=private%3Cvalue%3E&x=a%2Fb");
    assert_eq!(harness.hits.load(Ordering::SeqCst), 1);
    for (method, host, dest) in [(reqwest::Method::GET, "hub.test:8983", "document"), (reqwest::Method::GET, "hub.test", "empty"), (reqwest::Method::HEAD, "hub.test", "document"), (reqwest::Method::POST, "hub.test", "document")] {
        let before = harness.hits.load(Ordering::SeqCst);
        let response = client.request(method, &url).header(header::HOST, host).header(header::COOKIE, &harness.cookie)
            .header("sec-fetch-dest", dest).header("x-forwarded-proto", "https").send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_ne!(response.headers().get(header::CACHE_CONTROL).and_then(|value| value.to_str().ok()), Some("no-store"));
        let _ = response.bytes().await.unwrap();
        assert_eq!(harness.hits.load(Ordering::SeqCst), before + 1);
    }
}

#[tokio::test]
async fn cross_port_navigation_bounces_without_upstream_and_cross_port_mutations_are_forbidden() {
    let harness = harness().await;
    let path = format!("/_fwd/agent/{}/authority?token=unchanged", harness.port);
    let url = format!("{}{path}", harness.hub);
    let client = reqwest::Client::new();
    for (site, name, source) in [
        (Some("same-site"), header::REFERER, "https://hub.test:9000/"),
        (Some("same-site"), header::REFERER, "https://hub.test:9000/_fwd/other/9001/"),
        (Some("same-origin"), header::REFERER, "https://hub.test:9000/"),
        (None, header::REFERER, "https://hub.test:9000/"),
        (Some("same-site"), header::ORIGIN, "https://hub.test:9000"),
    ] {
        let mut request = client.get(&url).header(header::HOST, "hub.test").header(header::COOKIE, &harness.cookie)
            .header("sec-fetch-dest", "document").header("x-forwarded-proto", "https").header(name, source);
        if let Some(site) = site { request = request.header("sec-fetch-site", site); }
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert!(response.text().await.unwrap().contains("location.replace(location.href)"));
        assert_eq!(harness.hits.load(Ordering::SeqCst), 0);
    }
    let response = client.post(&url).header(header::HOST, "hub.test").header(header::COOKIE, &harness.cookie)
        .header(header::ORIGIN, "https://hub.test:9000").header("sec-fetch-site", "same-site")
        .header("x-forwarded-proto", "https").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let mut request = format!("{}/_fwd/agent/{}/authority-socket", harness.hub.replace("http:", "ws:"), harness.port).into_client_request().unwrap();
    for (name, value) in [("host", "hub.test"), ("origin", "https://hub.test:9000"), ("cookie", harness.cookie.as_str()), ("sec-fetch-site", "same-site"), ("x-forwarded-proto", "https")] {
        request.headers_mut().insert(axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(), value.parse().unwrap());
    }
    match tokio_tungstenite::connect_async(request).await.unwrap_err() {
        tokio_tungstenite::tungstenite::Error::Http(response) => assert_eq!(response.status(), StatusCode::FORBIDDEN),
        error => panic!("expected HTTP 403, got {error}"),
    }
    assert_eq!(harness.hits.load(Ordering::SeqCst), 0);
    let response = client.get(&url).header(header::HOST, "hub.test").header(header::COOKIE, &harness.cookie)
        .header("sec-fetch-dest", "document").header("x-forwarded-proto", "https").header("sec-fetch-site", "same-origin")
        .header(header::REFERER, format!("https://hub.test:8983{path}")).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["host"], format!("127.0.0.1:{}", harness.port));
    assert_eq!(body["uri"], "/authority?token=unchanged");
    assert_eq!(harness.hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn port_stripping_proxy_preserves_authority_for_posts_websockets_rewriting_and_fallback() {
    let harness = harness().await;
    let base = format!("{}/_fwd/agent/{}", harness.hub, harness.port);
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    for (host, origin, expected) in [
        ("hub.test", "https://hub.test:8983", StatusCode::OK),
        ("hub.test:8983", "https://hub.test:8983", StatusCode::OK),
        ("hub.test", "https://evil.test:8983", StatusCode::FORBIDDEN),
        ("hub.test", "http://hub.test:8983", StatusCode::FORBIDDEN),
        ("hub.test:8443", "https://hub.test:8983", StatusCode::FORBIDDEN),
    ] {
        let response = client.post(format!("{base}/authority")).header(header::COOKIE, &harness.cookie)
            .header(header::HOST, host).header(header::ORIGIN, origin).header("x-forwarded-proto", "https").send().await.unwrap();
        assert_eq!(response.status(), expected, "{host} {origin}");
        if expected == StatusCode::OK {
            assert_eq!(response.headers()[header::LOCATION], format!("/_fwd/agent/{}/next", harness.port));
            assert_eq!(response.text().await.unwrap(), format!("127.0.0.1:{}", harness.port));
        }
    }
    let response = client.get(format!("{base}/authority-html")).header(header::COOKIE, &harness.cookie)
        .header(header::HOST, "hub.test").header(header::ORIGIN, "https://hub.test:8983").header("x-forwarded-proto", "https").header("sec-fetch-dest", "document").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.text().await.unwrap().contains(&format!("/_fwd/agent/{}/app/", harness.port)));
    for referer in ["https://hub.test:8983", "https://evil.test:8983", "http://hub.test:8983"] {
        let response = client.get(format!("{}/asset.js", harness.hub)).header(header::HOST, "hub.test")
            .header(header::REFERER, format!("{referer}/_fwd/agent/{}/app", harness.port)).header("x-forwarded-proto", "https").send().await.unwrap();
        if referer == "https://hub.test:8983" {
            assert_eq!(response.status(), StatusCode::TEMPORARY_REDIRECT);
            assert_eq!(response.headers()[header::LOCATION], format!("/_fwd/agent/{}/asset.js", harness.port));
        } else { assert_ne!(response.status(), StatusCode::TEMPORARY_REDIRECT); }
    }
    let mut request = format!("{}/authority-socket", base.replace("http:", "ws:")).into_client_request().unwrap();
    for (name, value) in [(header::HOST, "hub.test"), (header::ORIGIN, "https://hub.test:8983"), (header::COOKIE, harness.cookie.as_str()), (header::HeaderName::from_static("x-forwarded-proto"), "https")] {
        request.headers_mut().insert(name, value.parse().unwrap());
    }
    let (mut socket, response) = tokio_tungstenite::connect_async(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap().into_text().unwrap(), format!("127.0.0.1:{}", harness.port));
}

#[tokio::test]
async fn upstream_headers_use_loopback_without_bypassing_browser_origin_checks() {
    let harness = harness().await;
    let prefix = format!("/_fwd/agent/{}", harness.port);
    let base = format!("{}{prefix}", harness.hub);
    let client = reqwest::Client::new();
    let local = format!("http://127.0.0.1:{}", harness.port);
    for method in [reqwest::Method::GET, reqwest::Method::POST] {
        for with_origin in [false, true] {
            let mut request = client.request(method.clone(), format!("{base}/local-headers"))
                .header(header::COOKIE, &harness.cookie).header(header::HOST, "192.0.2.1")
                .header("x-forwarded-proto", "https").header("sec-fetch-site", "same-origin")
                .header(header::REFERER, format!("https://192.0.2.1:8983{prefix}/app?q=a%2Fb"));
            if with_origin { request = request.header(header::ORIGIN, "https://192.0.2.1:8983"); }
            let response = request.send().await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let headers: serde_json::Value = response.json().await.unwrap();
            assert_eq!(headers["host"], format!("127.0.0.1:{}", harness.port));
            assert_eq!(headers["origin"], if with_origin { serde_json::json!(local) } else { serde_json::Value::Null });
            assert_eq!(headers["referer"], format!("{local}/app?q=a%2Fb"));
        }
    }
    let before = harness.hits.load(Ordering::SeqCst);
    for origin in ["null", "https://evil.test:8983"] {
        let response = client.post(format!("{base}/local-headers")).header(header::COOKIE, &harness.cookie)
            .header(header::HOST, "192.0.2.1:8983").header("x-forwarded-proto", "https")
            .header(header::ORIGIN, origin).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    assert_eq!(harness.hits.load(Ordering::SeqCst), before);
}

#[tokio::test]
async fn forwarding_recovers_browser_origin_without_forwarded_proto_or_fetch_metadata() {
    let harness = harness().await;
    let prefix = format!("/_fwd/agent/{}", harness.port);
    let base = format!("{}{prefix}", harness.hub);
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    for site in [None, Some("same-origin")] {
        for host in ["192.0.2.1", "192.0.2.1:3000"] {
            for method in [reqwest::Method::GET, reqwest::Method::POST] {
                let mut request = client.request(method, format!("{base}/local-headers"))
                    .header(header::COOKIE, &harness.cookie).header(header::HOST, host)
                    .header(header::ORIGIN, "https://192.0.2.1:8983")
                    .header(header::REFERER, format!("https://192.0.2.1:8983{prefix}/app"));
                if let Some(site) = site { request = request.header("sec-fetch-site", site); }
                let response = request.send().await.unwrap();
                assert_eq!(response.status(), StatusCode::OK);
                let body: serde_json::Value = response.json().await.unwrap();
                assert_eq!(body["origin"], format!("http://127.0.0.1:{}", harness.port));
                assert_eq!(body["referer"], format!("http://127.0.0.1:{}/app", harness.port));
            }
        }
        let mut request = format!("{}/authority-socket", base.replace("http:", "ws:")).into_client_request().unwrap();
        for (name, value) in [("host", "192.0.2.1"), ("origin", "https://192.0.2.1:8983"), ("cookie", harness.cookie.as_str())] {
            request.headers_mut().insert(name, value.parse().unwrap());
        }
        if let Some(site) = site { request.headers_mut().insert("sec-fetch-site", site.parse().unwrap()); }
        let (mut socket, response) = tokio_tungstenite::connect_async(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(socket.next().await.unwrap().unwrap().into_text().unwrap(), format!("127.0.0.1:{}", harness.port));
    }
    let response = client.get(format!("{base}/local-headers")).header(header::HOST, "192.0.2.1")
        .header(header::COOKIE, &harness.cookie).header("sec-fetch-dest", "document")
        .header(header::REFERER, format!("https://192.0.2.1:8983{prefix}/local-headers")).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response = client.get(format!("{}/asset.js", harness.hub)).header(header::HOST, "192.0.2.1")
        .header(header::REFERER, format!("https://192.0.2.1:8983{prefix}/app")).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(response.headers()[header::LOCATION], format!("{prefix}/asset.js"));
    let before = harness.hits.load(Ordering::SeqCst);
    for (site, origin) in [(None, "null"), (None, "https://evil.test:8983"), (Some("cross-site"), "https://192.0.2.1:8983"), (Some("same-site"), "https://192.0.2.1:8983")] {
        let mut request = client.post(format!("{base}/local-headers")).header(header::HOST, "192.0.2.1")
            .header(header::COOKIE, &harness.cookie).header(header::ORIGIN, origin);
        if let Some(site) = site { request = request.header("sec-fetch-site", site); }
        assert_eq!(request.send().await.unwrap().status(), StatusCode::FORBIDDEN);
        let mut request = format!("{}/authority-socket", base.replace("http:", "ws:")).into_client_request().unwrap();
        for (name, value) in [("host", "192.0.2.1"), ("origin", origin), ("cookie", harness.cookie.as_str())] {
            request.headers_mut().insert(name, value.parse().unwrap());
        }
        if let Some(site) = site { request.headers_mut().insert("sec-fetch-site", site.parse().unwrap()); }
        let error = tokio_tungstenite::connect_async(request).await.unwrap_err();
        assert!(matches!(error, tokio_tungstenite::tungstenite::Error::Http(response) if response.status() == StatusCode::FORBIDDEN));
    }
    assert_eq!(harness.hits.load(Ordering::SeqCst), before);
}

#[tokio::test]
async fn websocket_upgrade_crosses_data_tunnel() {
    let harness = harness().await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let activity = || client.get(format!("{}/api/hub/activity", harness.hub))
        .header(header::COOKIE, &harness.cookie).header("x-csrf-token", &harness.csrf);
    // Associate the test login with its browser before opening the tunnel.
    assert_eq!(activity().send().await.unwrap().status(), StatusCode::OK);
    let mut request = format!("{}/_fwd/agent/{}/socket", harness.hub.replace("http:", "ws:"), harness.port).into_client_request().unwrap();
    request.headers_mut().insert(header::COOKIE, harness.cookie.parse().unwrap());
    request.headers_mut().insert(header::ORIGIN, harness.hub.parse().unwrap());
    request.headers_mut().insert("sec-fetch-site", "same-origin".parse().unwrap());
    let (mut socket, response) = tokio_tungstenite::connect_async(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    socket.send(tokio_tungstenite::tungstenite::Message::Text("echo me".into())).await.unwrap();
    let message = tokio::time::timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    assert_eq!(message.into_text().unwrap(), "echo me");
    // The upgraded connection is still open. Count the WebSocket stream,
    // including frame headers, without waiting for EOF.
    let stats: serde_json::Value = activity().send().await.unwrap().json().await.unwrap();
    assert!(stats["browsers"][0]["sent"].as_u64().unwrap() >= 7);
    assert!(stats["browsers"][0]["received"].as_u64().unwrap() >= 7);
}

#[tokio::test]
async fn forwarded_event_stream_disables_proxy_buffering_and_preserves_resume_cursor() {
    let harness = harness().await;
    let client = reqwest::Client::new();
    let base = format!("{}/_fwd/agent/{}", harness.hub, harness.port);
    let path = "/api/events?token=fixture&sessionId=a%2Fb";
    let mut response = client.get(format!("{base}{path}")).header(header::COOKIE, &harness.cookie)
        .header(header::ACCEPT, "text/event-stream").header("last-event-id", "42")
        .header(header::ACCEPT_ENCODING, "gzip, br, zstd").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["x-accel-buffering"], "no");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "private, no-store, no-transform");
    let mut data = Vec::new();
    tokio::time::timeout(Duration::from_secs(2), async {
        while !data.ends_with(b"data: next\n\n") {
            data.extend_from_slice(&response.chunk().await.unwrap().unwrap());
        }
    }).await.unwrap();
    assert_eq!(data, format!("data: {path} from 42\n\nid: 43\ndata: next\n\n").as_bytes());
    let ordinary = client.get(format!("{base}/authority")).header(header::COOKIE, &harness.cookie)
        .header(header::ACCEPT, "text/event-stream").send().await.unwrap();
    assert!(!ordinary.headers().contains_key("x-accel-buffering"));
}

#[tokio::test]
async fn sse_flushes_through_full_router_without_compression_or_eof() {
    let harness = harness().await;
    let mut response = reqwest::Client::new().get(format!("{}/_fwd/agent/{}/events", harness.hub, harness.port))
        .header(header::COOKIE, &harness.cookie).header(header::ACCEPT_ENCODING, "gzip, br, zstd").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["x-accel-buffering"], "no");
    assert!(response.headers().get(header::CONTENT_ENCODING).is_none());
    assert!(response.headers().get(header::CONTENT_LENGTH).is_none());
    let first = tokio::time::timeout(Duration::from_secs(2), response.chunk()).await.unwrap().unwrap().unwrap();
    assert_eq!(first, "data: first\n\n");
}

#[tokio::test]
async fn mux_tunnel_handles_high_concurrency_large_streaming_ws_sse_rst_and_stale_retry() {
    use filebox_protocol::tunnel_mux as proto_mux;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::Message as WsMsg;

    let harness = harness().await;
    // Upgrade mock agent to advertise tunnel_mux and spawn a real mux lane responder
    let (tx, mut rx) = tokio::sync::mpsc::channel(64);
    let untrusted_override = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let untrusted_flag = untrusted_override.clone();
    let mux_lanes_opened = Arc::new(AtomicUsize::new(0));
    let lanes_counter = mux_lanes_opened.clone();
    let hub_ws_url = format!("{}/ws/agent-data", harness.hub.replace("http:", "ws:"));
    {
        let mut inner = harness.state.inner.write().await;
        inner.agents.register(
            "agent".into(),
            "mock-mux".into(),
            tx,
            Arc::new(tokio::sync::Notify::new()),
            0,
            vec![],
            0,
            vec![],
            Capabilities { port_forward: true, tunnel_mux: true, ..Default::default() },
            None,
        );
        inner.agents.get_mut("agent").unwrap().forwards = vec![
            ForwardConfig { port: harness.port, name: "local".into(), keep_prefix: false, trusted: true },
        ];
    }

    let agent_mux_task = tokio::spawn(async move {
        while let Some(message) = rx.recv().await {
            if let HubMessage::TunnelMuxOpen { ticket, compression, mirror: None } = message {
                lanes_counter.fetch_add(1, Ordering::SeqCst);
                let url = hub_ws_url.clone();
                let untrusted = untrusted_flag.clone();
                tokio::spawn(async move {
                    let mut req = url.into_client_request().unwrap();
                    req.headers_mut().insert("x-filebox-ticket", ticket.parse().unwrap());
                    req.headers_mut().insert("x-filebox-agent", "agent".parse().unwrap());
                    let Ok((mut socket, _)) = tokio_tungstenite::connect_async(req).await else { return; };
                    let _ = socket.send(WsMsg::Binary(proto_mux::encode_lane_ready().into())).await;
                    let (mut sink, mut source) = socket.split();
                    let (out_tx, mut out_rx) = tokio::sync::mpsc::unbounded_channel::<WsMsg>();
                    let writer = tokio::spawn(async move {
                        while let Some(msg) = out_rx.recv().await {
                            if sink.send(msg).await.is_err() { break; }
                        }
                    });
                    let streams: Arc<Mutex<HashMap<u32, (tokio::sync::mpsc::UnboundedSender<Option<Vec<u8>>>, Arc<AtomicUsize>, Arc<tokio::sync::Notify>)>>> =
                        Arc::new(Mutex::new(HashMap::new()));
                    while let Some(Ok(WsMsg::Binary(raw))) = source.next().await {
                        let Ok((hdr, payload)) = proto_mux::decode_header(&raw, compression) else { break; };
                        match hdr.kind {
                            proto_mux::MuxKind::Open => {
                                let port = proto_mux::decode_open_port(payload).unwrap();
                                if untrusted.load(Ordering::SeqCst) {
                                    let _ = out_tx.send(WsMsg::Binary(proto_mux::encode_rst(hdr.stream_id, proto_mux::RST_PORT_NOT_TRUSTED).into()));
                                    continue;
                                }
                                let (in_tx, mut in_rx) = tokio::sync::mpsc::unbounded_channel::<Option<Vec<u8>>>();
                                let win = Arc::new(AtomicUsize::new(proto_mux::MUX_INITIAL_WINDOW as usize));
                                let notify = Arc::new(tokio::sync::Notify::new());
                                streams.lock().unwrap().insert(hdr.stream_id, (in_tx, win.clone(), notify.clone()));
                                let out = out_tx.clone();
                                let smap = streams.clone();
                                let sid = hdr.stream_id;
                                tokio::spawn(async move {
                                    let Ok(tcp) = tokio::net::TcpStream::connect(("127.0.0.1", port)).await else {
                                        smap.lock().unwrap().remove(&sid);
                                        let _ = out.send(WsMsg::Binary(proto_mux::encode_rst(sid, proto_mux::RST_REFUSED).into()));
                                        return;
                                    };
                                    let _ = tcp.set_nodelay(true);
                                    let (mut tr, mut tw) = tcp.into_split();
                                    let out_r = out.clone();
                                    let to_hub = async move {
                                        let mut buf = vec![0u8; proto_mux::MUX_MAX_DATA_CHUNK];
                                        let mut comp = proto_mux::AdaptiveCompressor::new(compression);
                                        loop {
                                            let budget = loop {
                                                let avail = win.load(Ordering::Acquire);
                                                if avail > 0 { break avail.min(proto_mux::MUX_MAX_DATA_CHUNK); }
                                                let n = notify.notified();
                                                if win.load(Ordering::Acquire) > 0 { continue; }
                                                n.await;
                                            };
                                            let n = tr.read(&mut buf[..budget]).await.unwrap_or(0);
                                            if n == 0 {
                                                let _ = out_r.send(WsMsg::Binary(proto_mux::encode_fin(sid).into()));
                                                break;
                                            }
                                            let frame = comp.encode_data(sid, &buf[..n]).unwrap();
                                            win.fetch_sub(frame.len() - proto_mux::MUX_HEADER_LEN, Ordering::AcqRel);
                                            if out_r.send(WsMsg::Binary(frame.into())).is_err() { break; }
                                        }
                                    };
                                    let out_w = out.clone();
                                    let to_tcp = async move {
                                        let mut consumed = 0usize;
                                        while let Some(item) = in_rx.recv().await {
                                            match item {
                                                Some(data) => {
                                                    let wire = data.len();
                                                    if tw.write_all(&data).await.is_err() { break; }
                                                    consumed += wire;
                                                    if consumed >= (proto_mux::MUX_INITIAL_WINDOW as usize) / 2 {
                                                        let _ = out_w.send(WsMsg::Binary(proto_mux::encode_window_update(sid, consumed as u32).into()));
                                                        consumed = 0;
                                                    }
                                                }
                                                None => { let _ = tw.shutdown().await; break; }
                                            }
                                        }
                                    };
                                    let _ = tokio::join!(to_hub, to_tcp);
                                    smap.lock().unwrap().remove(&sid);
                                });
                            }
                            proto_mux::MuxKind::Data => {
                                let data = if hdr.is_compressed() {
                                    proto_mux::decompress_data(payload).unwrap()
                                } else {
                                    payload.to_vec()
                                };
                                if let Some((tx, _, _)) = streams.lock().unwrap().get(&hdr.stream_id) {
                                    let _ = tx.send(Some(data));
                                }
                            }
                            proto_mux::MuxKind::Fin => {
                                if let Some((tx, _, _)) = streams.lock().unwrap().get(&hdr.stream_id) {
                                    let _ = tx.send(None);
                                }
                            }
                            proto_mux::MuxKind::Rst => {
                                streams.lock().unwrap().remove(&hdr.stream_id);
                            }
                            proto_mux::MuxKind::WindowUpdate => {
                                let inc = proto_mux::decode_window_increment(payload).unwrap();
                                if let Some((_, win, notify)) = streams.lock().unwrap().get(&hdr.stream_id) {
                                    win.fetch_add(inc as usize, Ordering::AcqRel);
                                    notify.notify_waiters();
                                }
                            }
                            proto_mux::MuxKind::LaneReady => {}
                        }
                    }
                    writer.abort();
                });
            }
        }
    });

    let client = reqwest::Client::new();
    let base = format!("{}/_fwd/agent/{}", harness.hub, harness.port);

    // 1. 48 concurrent requests share <= 4 persistent mux lanes!
    let mut futs = Vec::new();
    for _ in 0..48 {
        let client = client.clone();
        let url = format!("{base}/");
        let cookie = harness.cookie.clone();
        futs.push(tokio::spawn(async move {
            let resp = client.get(&url).header(header::COOKIE, &cookie).header(header::ACCEPT, "text/html").send().await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let text = resp.text().await.unwrap();
            assert!(text.contains("local service"));
            assert!(text.contains("__fileboxForwardShim"));
        }));
    }
    for fut in futs { fut.await.unwrap(); }
    let lanes = mux_lanes_opened.load(Ordering::SeqCst);
    assert!((1..=4).contains(&lanes), "expected 1..=4 mux lanes for 48 concurrent requests, got {lanes}");

    // 2. Large 8 MiB streaming across flow-control window updates + 2 MiB POST echo
    let large = client.get(format!("{base}/large")).header(header::COOKIE, &harness.cookie).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(large.status(), StatusCode::OK);
    let body = large.text().await.unwrap();
    assert_eq!(body.len(), 8 * 1024 * 1024 + 6 + super::rewrite::SHIM.len() + 17);

    let payload = vec![b'q'; 2 * 1024 * 1024];
    let echoed = client.post(format!("{base}/echo")).header(header::COOKIE, &harness.cookie).header("sec-fetch-site", "same-origin").body(payload.clone()).send().await.unwrap();
    assert_eq!(echoed.status(), StatusCode::OK);
    assert_eq!(echoed.bytes().await.unwrap().as_ref(), payload);

    // 3. WebSocket upgrade + echo over mux
    let mut ws_req = format!("{}/socket", base.replace("http:", "ws:")).into_client_request().unwrap();
    ws_req.headers_mut().insert(header::COOKIE, harness.cookie.parse().unwrap());
    ws_req.headers_mut().insert(header::ORIGIN, harness.hub.parse().unwrap());
    ws_req.headers_mut().insert("sec-fetch-site", "same-origin".parse().unwrap());
    let (mut ws, ws_resp) = tokio_tungstenite::connect_async(ws_req).await.unwrap();
    assert_eq!(ws_resp.status(), StatusCode::SWITCHING_PROTOCOLS);
    ws.send(WsMsg::Text("mux-echo".into())).await.unwrap();
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), ws.next()).await.unwrap().unwrap().unwrap().into_text().unwrap(), "mux-echo");

    // 4. SSE flushes immediately over mux without compression
    let mut sse = client.get(format!("{base}/events")).header(header::COOKIE, &harness.cookie).header(header::ACCEPT_ENCODING, "zstd, gzip").send().await.unwrap();
    assert_eq!(sse.status(), StatusCode::OK);
    assert!(sse.headers().get(header::CONTENT_ENCODING).is_none());
    assert_eq!(tokio::time::timeout(Duration::from_secs(2), sse.chunk()).await.unwrap().unwrap().unwrap(), "data: first\n\n");

    // 5. Agent-side RST_PORT_NOT_TRUSTED maps to 403 Forbidden even when Hub thinks trusted;
    // document navigations get an HTML page with a no-referrer Back to filebox link.
    harness.state.tunnels.idle.lock().unwrap().clear();
    untrusted_override.store(true, Ordering::SeqCst);
    let denied = client.get(format!("{base}/")).header(header::COOKIE, &harness.cookie).send().await.unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert!(denied.text().await.unwrap().contains("Port not trusted by agent"));
    let denied_doc = client.get(format!("{base}/"))
        .header(header::COOKIE, &harness.cookie)
        .header(header::ACCEPT, "text/html")
        .send().await.unwrap();
    assert_eq!(denied_doc.status(), StatusCode::FORBIDDEN);
    let denied_html = denied_doc.text().await.unwrap();
    assert!(denied_html.contains("Port not trusted by agent"));
    assert!(denied_html.contains("Back to filebox"));
    assert!(denied_html.contains("referrerpolicy=\"no-referrer\""));
    untrusted_override.store(false, Ordering::SeqCst);

    // 6. Stale pooled connection transparent 1x retry: poison idle pool with a closed peer
    let (io, peer) = tokio::io::duplex(1024);
    let (sender, driver) = hyper::client::conn::http1::handshake::<_, axum::body::Body>(hyper_util::rt::TokioIo::new(io)).await.unwrap();
    tokio::spawn(driver);
    drop(peer); // peer closed before request!
    harness.state.tunnels.put_idle(("agent".into(), harness.port), pool::Connection {
        sender,
        cancel: CancellationToken::new(),
        reset_code: Arc::new(AtomicU8::new(mux::RST_NONE)),
        received_any_data: Arc::new(AtomicBool::new(false)),
        affinity: None,
        from_pool: true,
    });
    let retried = client.get(format!("{base}/")).header(header::COOKIE, &harness.cookie).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(retried.status(), StatusCode::OK);
    assert!(retried.text().await.unwrap().contains("local service"));

    agent_mux_task.abort();
}
