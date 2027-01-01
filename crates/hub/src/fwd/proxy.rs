use axum::{body::{Body, HttpBody}, extract::{Request, State}, http::{header, HeaderMap, HeaderValue, Method, StatusCode}, middleware::Next, response::{IntoResponse, Redirect, Response}};
use futures_util::StreamExt;
use base64::Engine;
use sha2::{Digest, Sha256};
use hyper_util::rt::TokioIo;
use crate::{state::AppState, routes::middleware::{session_cookie, session_cookie_name, csrf_cookie_name}};
use super::rewrite;

const FIRST_BYTE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

fn browser_origin(headers: &HeaderMap) -> Option<axum::http::Uri> {
    let authority = headers.get(header::HOST)?.to_str().ok()?.parse::<axum::http::uri::Authority>().ok()?;
    if headers.get("sec-fetch-site").is_some_and(|site| site != "same-origin") { return None; }
    let source = headers.get(header::ORIGIN).or_else(|| headers.get(header::REFERER))?
        .to_str().ok()?.parse::<axum::http::Uri>().ok()?;
    if !headers.contains_key(header::ORIGIN) && !source.path().starts_with("/_fwd/") { return None; }
    if !matches!(source.scheme_str(), Some("http" | "https")) { return None; }
    let candidate = source.authority()?;
    if candidate.host() != authority.host() || candidate.as_str().contains('@') { return None; }
    Some(source)
}

fn request_host(request: &Request) -> Option<String> {
    if !request.headers().contains_key("x-forwarded-proto") && request.uri().scheme().is_none() {
        if let Some(source) = browser_origin(request.headers()) { return source.authority().map(|authority| authority.to_string()); }
    }
    effective_host(request.headers(), request_is_https(request))
}

fn recovered_host(headers: &HeaderMap, secure: bool) -> Option<String> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    let authority = host.parse::<axum::http::uri::Authority>().ok()?;
    if authority.port().is_some() || headers.get("sec-fetch-site").is_some_and(|site| site != "same-origin") { return None; }
    let source = headers.get(header::ORIGIN).or_else(|| headers.get(header::REFERER))?
        .to_str().ok()?.parse::<axum::http::Uri>().ok()?;
    if !headers.contains_key(header::ORIGIN) && !source.path().starts_with("/_fwd/") { return None; }
    if source.scheme_str() != Some(if secure { "https" } else { "http" }) { return None; }
    source.authority().filter(|candidate| candidate.host() == authority.host() && !candidate.as_str().contains('@')).map(|candidate| candidate.to_string())
}

fn effective_host(headers: &HeaderMap, secure: bool) -> Option<String> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    host.parse::<axum::http::uri::Authority>().ok()?;
    Some(recovered_host(headers, secure).unwrap_or_else(|| host.into()))
}

fn origin(host: &str, secure: bool) -> Option<url::Url> {
    let scheme = if secure { "https" } else { "http" };
    let url = url::Url::parse(&format!("{scheme}://{host}" )).ok()?;
    if url.username().is_empty() && url.password().is_none() { Some(url) } else { None }
}

fn safe_origin(headers: &HeaderMap, own: &url::Url, check_site: bool) -> bool {
    if check_site && headers.get("sec-fetch-site").is_some_and(|v| v != "same-origin" && v != "none") { return false; }
    if let Some(value) = headers.get(header::ORIGIN) {
        return value.to_str().ok().is_some_and(|value| value == own.origin().ascii_serialization());
    }
    true
}

fn request_is_https(request: &Request) -> bool {
    request.uri().scheme_str() == Some("https") || request.headers().get("x-forwarded-proto").is_some_and(|v| v == "https")
        || (request.uri().scheme().is_none() && !request.headers().contains_key("x-forwarded-proto")
            && browser_origin(request.headers()).is_some_and(|source| source.scheme_str() == Some("https")))
}

fn failure_html(status: StatusCode, title: &str, heading: &str, message: &str) -> Response {
    (
        status,
        axum::response::Html(format!(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\"><meta name=\"theme-color\" content=\"#f8fafc\"><title>{title}</title><style>*{{box-sizing:border-box;margin:0;padding:0}}html,body{{height:100%;background:#f8fafc;color:#0f172a;font-family:Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif}}body{{display:flex;align-items:center;justify-content:center;padding:max(24px,env(safe-area-inset-top,0px)) max(24px,env(safe-area-inset-right,0px)) max(24px,env(safe-area-inset-bottom,0px)) max(24px,env(safe-area-inset-left,0px))}}main{{max-width:360px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:22px 20px;text-align:center}}h1{{font-size:16px;font-weight:600;margin-bottom:8px}}p{{font-size:13px;line-height:1.5;color:#475569;margin-bottom:16px}}a{{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 14px;border-radius:6px;background:#2563eb;color:#ffffff;font-size:13px;font-weight:500;text-decoration:none}}</style></head><body><main><h1>{heading}</h1><p>{message}</p><a href=\"/\" referrerpolicy=\"no-referrer\" rel=\"noreferrer\">Back to filebox</a></main></body></html>"
        )),
    )
        .into_response()
}

fn failure(status: StatusCode, document: bool) -> Response {
    if status == StatusCode::FORBIDDEN {
        const MSG: &str = "Port not trusted by agent. Add it to the agent's trusted_ports.";
        if !document {
            return (status, MSG).into_response();
        }
        return failure_html(status, "Forward forbidden", "Forbidden", MSG);
    }
    if status == StatusCode::NOT_FOUND {
        if !document {
            return status.into_response();
        }
        return failure_html(
            status,
            "Forward not found",
            "Forward unavailable",
            "This agent may be offline or the port is no longer forwarded.",
        );
    }
    let reason = status.canonical_reason().unwrap_or("Forward unavailable");
    failure_html(
        status,
        "Forward unavailable",
        reason,
        "Check the agent and local web service, then retry.",
    )
}

fn authority_bounce() -> Response {
    const SCRIPT: &str = "location.replace(location.href)";
    static CSP: std::sync::OnceLock<HeaderValue> = std::sync::OnceLock::new();
    let csp = CSP.get_or_init(|| {
        let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(SCRIPT.as_bytes()));
        HeaderValue::from_str(&format!("default-src 'none'; script-src 'sha256-{hash}'; base-uri 'none'; frame-ancestors 'self'")).unwrap()
    });
    let mut response = axum::response::Html(format!("<!doctype html><html><head><title>Opening forward</title></head><body><script>{SCRIPT}</script><noscript><a href=\"\">Continue</a></noscript></body></html>")).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    headers.insert("x-filebox-forward", HeaderValue::from_static("1"));
    headers.insert(header::CONTENT_SECURITY_POLICY, csp.clone());
    response
}

fn spa_shell() -> Response {
    const SCRIPT: &str = include_str!("../../assets/fwd-spa.js");
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(SCRIPT.as_bytes()));
    let mut response = axum::response::Html(format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Filebox</title></head><body><iframe title="Forwarded app" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe><a hidden rel="noreferrer">Unable to embed this app. Open in standard mode</a><script>{SCRIPT}</script></body></html>"#
    )).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_str(&format!(
        "default-src 'none'; script-src 'sha256-{hash}'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    )).unwrap());
    response
}

pub async fn proxy(State(state): State<AppState>, mut request: Request) -> Response {
    let document = super::body::document(request.method(), request.headers());
    let sid = session_cookie(request.headers(), &state.cookie_suffix);
    let path = request.uri().path().to_string();
    let (parsed_agent, parsed_port, parsed_rest) = {
        let mut segments = path.trim_start_matches("/_fwd/").splitn(3, '/');
        let agent = segments.next().unwrap_or_default();
        let port = segments.next().and_then(|p| p.parse::<u16>().ok()).filter(|p| *p != 0);
        let rest = segments.next();
        (agent, port, rest)
    };

    // Enroll the cancellation scope before releasing this lock. Logout
    // or port removal cannot fall between authorization and enrollment.
    let inner = state.inner.read().await;
    let (cookie_session, session, forward_lookup) = {
        let cookie_session = sid.as_deref().and_then(|s| inner.sessions.get_session(s).cloned());
        let session = cookie_session.clone().or_else(|| {
            super::manifest::Signer::authenticate(&inner.sessions, request.method(), request.headers(), request.uri(), super::manifest::now())
        });
        let forward_lookup = if session.is_some() && parsed_rest.is_some() {
            parsed_port.map(|port| {
                inner.agents.get(parsed_agent)
                    .filter(|a| a.status != crate::agent_registry::AgentStatus::Offline && a.capabilities.port_forward)
                    .and_then(|a| a.pending_forwards.as_ref().map(|(_, forwards)| forwards).unwrap_or(&a.forwards).iter().find(|f| f.port == port)
                        .map(|f| (f.keep_prefix, f.trusted, a.forward_generation)))
            })
        } else {
            None
        };
        (cookie_session, session, forward_lookup)
    };
    let Some(session) = session else {
        return if document && request.method() == Method::GET {
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            query.append_pair("next", request.uri().path_and_query().map(|value| value.as_str()).unwrap_or("/"));
            Redirect::to(&format!("/?{}", query.finish())).into_response()
        } else { StatusCode::UNAUTHORIZED.into_response() };
    };
    let websocket = request.headers().get(header::UPGRADE).is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"))
        && request.headers().get(header::CONNECTION).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|v| v.trim().eq_ignore_ascii_case("upgrade")));
    let Some(host) = request_host(&request) else { return StatusCode::BAD_REQUEST.into_response(); };
    let Some(own) = origin(&host, request_is_https(&request)) else { return StatusCode::BAD_REQUEST.into_response(); };
    if request.method() == Method::GET && document && !websocket
        && request.headers().get("sec-fetch-dest").is_none_or(|dest| dest == "document" || dest == "iframe")
        && recovered_host(request.headers(), request_is_https(&request)).is_none()
        && host.parse::<axum::http::uri::Authority>().is_ok_and(|authority| authority.port().is_none()) {
        return authority_bounce();
    }
    if !safe_origin(request.headers(), &own, websocket || !matches!(*request.method(), Method::GET | Method::HEAD))
        || request.headers().get("sec-fetch-dest").is_some_and(|v| v == "serviceworker") {
        return StatusCode::FORBIDDEN.into_response();
    }
    if request.method() == Method::CONNECT { return StatusCode::METHOD_NOT_ALLOWED.into_response(); }
    let agent = parsed_agent;
    let Some(port) = parsed_port else { return failure(StatusCode::NOT_FOUND, document); };
    let rest = parsed_rest;
    if rest.is_none() {
        let query = request.uri().query().map(|q| format!("?{q}")).unwrap_or_default();
        return Redirect::permanent(&format!("{path}/{query}")).into_response();
    }
    let prefix = format!("/_fwd/{agent}/{port}");
    let Some((keep_prefix, trusted, generation)) = forward_lookup.flatten() else { return failure(StatusCode::NOT_FOUND, document); };
    if !trusted { return failure(StatusCode::FORBIDDEN, document); }
    if !keep_prefix && document && !websocket && request.method() == Method::GET
        && rest.is_some_and(|path| path.starts_with("__filebox_spa/"))
        && request.headers().get("sec-fetch-dest").is_none_or(|v| v == "document") {
        return spa_shell();
    }
    let meter = state.activity.meter(&session.principal_id, agent);
    let scope = state.tunnels.scope(state.clone(), session.principal_id.clone(), session.expires_at, agent.into(), port);
    drop(inner);
    let base = own.join(request.uri().path_and_query().unwrap().as_str()).unwrap();
    let signer = super::manifest::Signer::new(base, prefix.clone(), session);
    if rest == Some(super::manifest::ENDPOINT) {
        if cookie_session.is_none() || request.method() != Method::GET { return StatusCode::UNAUTHORIZED.into_response(); }
        let href = request.uri().query().and_then(|q| url::form_urlencoded::parse(q.as_bytes()).find(|(key, _)| key == "url")).and_then(|(_, value)| signer.href(&value));
        return match href {
            Some(href) => ([(header::CACHE_CONTROL, "private, no-store")], axum::Json(serde_json::json!({"href":href}))).into_response(),
            None => StatusCode::BAD_REQUEST.into_response(),
        };
    }
    let (clean_target, _) = super::manifest::clean(request.uri());
    let target = if keep_prefix { clean_target } else { clean_target.strip_prefix(&prefix).unwrap().to_string() };
    let mut headers = rewrite::sanitize(request.headers(), websocket);
    let upstream_host = format!("127.0.0.1:{port}");
    headers.insert(header::HOST, HeaderValue::from_str(&upstream_host).unwrap());
    if headers.contains_key(header::ORIGIN) {
        headers.insert(header::ORIGIN, HeaderValue::from_str(&format!("http://{upstream_host}")).unwrap());
    }
    if let Some(mut referer) = headers.get(header::REFERER).and_then(|v| v.to_str().ok()).and_then(|v| url::Url::parse(v).ok()) {
        headers.remove(header::REFERER);
        if matches!(referer.scheme(), "http" | "https") && referer.origin() == own.origin() {
            let path = referer.path().to_string();
            if !keep_prefix { if let Some(path) = path.strip_prefix(&format!("{prefix}/")) { referer.set_path(&format!("/{path}")); } }
            referer.set_scheme("http").unwrap();
            referer.set_host(Some("127.0.0.1")).unwrap();
            referer.set_port(Some(port)).unwrap();
            if let Ok(value) = HeaderValue::from_str(referer.as_str()) { headers.insert(header::REFERER, value); }
        }
    }
    let reserved = [session_cookie_name(true, &state.cookie_suffix), session_cookie_name(false, &state.cookie_suffix), csrf_cookie_name(true, &state.cookie_suffix), csrf_cookie_name(false, &state.cookie_suffix)];
    let cookies = headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).map(str::trim)
        .filter(|v| v.split_once('=').is_some_and(|(name, _)| !reserved.iter().any(|r| r == name.trim()))).collect::<Vec<_>>().join("; ");
    let cookies = rewrite::request_cookie(&cookies);
    headers.remove(header::COOKIE);
    if !cookies.is_empty() { if let Ok(value) = HeaderValue::from_str(&cookies) { headers.insert(header::COOKIE, value); } }
    let forwarding: Vec<_> = headers.keys().filter(|n| n.as_str() == "forwarded" || n.as_str().starts_with("x-forwarded-") || matches!(n.as_str(), "x-real-ip" | "x-original-url" | "x-original-uri" | "x-rewrite-url" | "x-client-ip" | "true-client-ip") || n.as_str().starts_with("x-filebox-")).cloned().collect();
    for name in forwarding { headers.remove(name); }
    if let Ok(value) = HeaderValue::from_str(&prefix) { headers.insert("x-forwarded-prefix", value); }
    let route: [u8; 32] = Sha256::new().chain_update(request.method().as_str())
        .chain_update([0]).chain_update(request.uri().path()).finalize().into();
    let hint = (port, route);
    let owner = (agent.to_string(), generation);
    let explicit = websocket || super::body::streaming_request(&headers);
    let learned = !explicit && state.tunnels.streaming.lock().unwrap().get(&owner)
        .and_then(|routes| routes.get(&hint)).is_some_and(|seen| seen.elapsed().as_secs() < 600);
    let streaming = explicit || learned;
    if document || (streaming && !websocket) {
        headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    }
    let replayable = !websocket
        && matches!(*request.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        && request.body().size_hint().exact() == Some(0);
    let retry_headers = replayable.then(|| headers.clone());
    let retry_target = replayable.then(|| target.clone());
    let browser_upgrade = websocket.then(|| hyper::upgrade::on(&mut request));
    let body = meter.clone().web_request(std::mem::replace(request.body_mut(), Body::empty()));

    let mut connection = tokio::select! {
        biased;
        _ = scope.cancel.cancelled() => return StatusCode::UNAUTHORIZED.into_response(),
        result = tokio::time::timeout(FIRST_BYTE_TIMEOUT, super::pool::connect(&state, agent, generation, port, !websocket, streaming)) => match result {
            Ok(Ok(connection)) => connection, Ok(Err(status)) => return failure(status, document), Err(_) => return failure(StatusCode::GATEWAY_TIMEOUT, document),
        }
    };
    scope.attach(&connection.cancel);
    let mut upstream_req = match Request::builder().method(request.method().clone()).uri(target).body(body) {
        Ok(request) => request, Err(_) => return StatusCode::BAD_REQUEST.into_response(),
    };
    *upstream_req.headers_mut() = headers;
    let mut upstream = match tokio::select! {
        biased;
        _ = scope.cancel.cancelled() => return StatusCode::UNAUTHORIZED.into_response(),
        result = tokio::time::timeout(FIRST_BYTE_TIMEOUT, connection.sender.send_request(upstream_req)) => result,
    } {
        Ok(Ok(response)) => response,
        Err(_) => return failure(StatusCode::GATEWAY_TIMEOUT, document),
        Ok(Err(_)) => {
            let rst = connection.reset_code();
            if rst == filebox_protocol::tunnel_mux::RST_PORT_NOT_TRUSTED {
                return failure(StatusCode::FORBIDDEN, document);
            }
            // Transparent 1x retry for bodyless idempotent requests when a pooled
            // keep-alive socket closed or a mux lane dropped before any response byte.
            let can_retry = replayable && (connection.from_pool || (rst == super::mux::RST_LANE_CLOSED && !connection.received_any_data()));
            if !can_retry {
                return failure(StatusCode::BAD_GATEWAY, document);
            }
            drop(connection);
            connection = tokio::select! {
                biased;
                _ = scope.cancel.cancelled() => return StatusCode::UNAUTHORIZED.into_response(),
                result = tokio::time::timeout(FIRST_BYTE_TIMEOUT, super::pool::connect(&state, agent, generation, port, false, streaming)) => match result {
                    Ok(Ok(connection)) => connection, Ok(Err(status)) => return failure(status, document), Err(_) => return failure(StatusCode::GATEWAY_TIMEOUT, document),
                }
            };
            scope.attach(&connection.cancel);
            let mut retry_req = match Request::builder().method(request.method().clone()).uri(retry_target.unwrap()).body(Body::empty()) {
                Ok(request) => request, Err(_) => return StatusCode::BAD_REQUEST.into_response(),
            };
            *retry_req.headers_mut() = retry_headers.unwrap();
            match tokio::select! {
                biased;
                _ = scope.cancel.cancelled() => return StatusCode::UNAUTHORIZED.into_response(),
                result = tokio::time::timeout(FIRST_BYTE_TIMEOUT, connection.sender.send_request(retry_req)) => result,
            } {
                Ok(Ok(response)) => response,
                Ok(Err(_)) => {
                    if connection.reset_code() == filebox_protocol::tunnel_mux::RST_PORT_NOT_TRUSTED {
                        return failure(StatusCode::FORBIDDEN, document);
                    }
                    return failure(StatusCode::BAD_GATEWAY, document);
                }
                Err(_) => return failure(StatusCode::GATEWAY_TIMEOUT, document),
            }
        }
    };
    let cancel = connection.cancel.clone();
    let mut headers = rewrite::response_headers(upstream.headers(), websocket, &prefix, &host, port, request_is_https(&request));
    if super::manifest::clean(request.uri()).1.is_some() { headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store")); }
    let status = upstream.status();
    let stream_response = super::body::streaming_response(&headers);
    if !explicit && (stream_response || learned) {
        let inner = state.inner.read().await;
        if inner.agents.get(agent).is_some_and(|a| a.forward_generation == generation) {
            let mut hints = state.tunnels.streaming.lock().unwrap();
            let routes = hints.entry(owner).or_default();
            if stream_response {
                if routes.len() >= 128 && !routes.contains_key(&hint) {
                    if let Some(old) = routes.iter().min_by_key(|(_, seen)| **seen).map(|(k, _)| *k) {
                        routes.remove(&old);
                    }
                }
                routes.insert(hint, std::time::Instant::now());
            } else {
                routes.remove(&hint);
            }
        }
    }
    let reusable = !streaming && !stream_response && !status.is_client_error() && !status.is_server_error();
    let protection = if stream_response && !streaming {
        connection.affinity.as_ref().and_then(super::mux::Affinity::protect)
    } else { None };
    if status == StatusCode::SWITCHING_PROTOCOLS {
        let Some(browser) = browser_upgrade else { return StatusCode::BAD_GATEWAY.into_response(); };
        let service = hyper::upgrade::on(&mut upstream);
        tokio::spawn(async move {
            let _connection = connection;
            let _scope = scope;
            tokio::select! {
                _ = cancel.cancelled() => {},
                _ = async {
                    if let (Ok(browser), Ok(service)) = (browser.await, service.await) {
                        let _ = tokio::io::copy_bidirectional_with_sizes(&mut meter.upgraded(TokioIo::new(browser)), &mut TokioIo::new(service), 64 * 1024, 64 * 1024).await;
                    }
                } => {}
            }
        });
        let mut response = Response::new(Body::empty());
        *response.status_mut() = status;
        *response.headers_mut() = headers;
        return response;
    }
    let body = super::body::transform(Body::new(upstream.into_body()), &mut headers, request.method(), status, request.headers(), (prefix, host.into(), port, Some(signer)));
    let mut stream = body.into_data_stream();
    let pool_key = (agent.to_string(), port);
    let body = {
        let body_stream: std::pin::Pin<Box<dyn futures_util::Stream<Item = Result<axum::body::Bytes, std::io::Error>> + Send>> = Box::pin(async_stream::try_stream! {
            let scope = scope;
            let _protection = protection;
            let mut connection = Some(connection);
            loop {
                let item = tokio::select! {
                    _ = cancel.cancelled() => Err(std::io::Error::other("Agent disconnected")),
                    item = stream.next() => Ok(item),
                }?;
                match item {
                    Some(bytes) => yield bytes.map_err(std::io::Error::other)?,
                    None => {
                        if !scope.cancel.is_cancelled() && reusable {
                            scope.recycle(pool_key, connection.take().unwrap());
                        }
                        break;
                    }
                }
            }
        });
        Body::from_stream(body_stream)
    };
    let mut response = Response::new(meter.web_response(body));
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    response
}

fn fallback_target(path_query: &str, referer: &str, own: &url::Url) -> Option<String> {
    let path = path_query.split('?').next()?;
    if path.starts_with("/_fwd/") || matches!(path, "/ws/agent" | "/ws/agent-data") { return None; }
    let referer = url::Url::parse(referer).ok()?;
    // `Url::origin` on non-http(s) URLs (nested blob:) has been a stack
    // overflow vector; only http(s) referrers can ever match our origin.
    if !matches!(referer.scheme(), "http" | "https") { return None; }
    if referer.origin() != own.origin() { return None; }
    let mut parts = referer.path().strip_prefix("/_fwd/")?.splitn(3, '/');
    let agent = parts.next().filter(|s| !s.is_empty())?;
    let port = parts.next()?.parse::<u16>().ok().filter(|p| *p != 0)?;
    parts.next()?;
    Some(format!("/_fwd/{agent}/{port}{path_query}"))
}

pub async fn referer_fallback(request: Request, next: Next) -> Response {
    let secure = request_is_https(&request);
    if let Some(target) = request_host(&request).and_then(|host| origin(&host, secure)).and_then(|own| {
        fallback_target(request.uri().path_and_query()?.as_str(), request.headers().get(header::REFERER)?.to_str().ok()?, &own)
    }) { return Redirect::temporary(&target).into_response(); }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_requires_trusted_fetch_site_and_a_forwarding_referer() {
        for name in [header::ORIGIN, header::REFERER] {
            for site in [None, Some("same-origin"), Some("same-site"), Some("cross-site"), Some("none"), Some("")] {
                let mut headers = HeaderMap::new();
                headers.insert(header::HOST, HeaderValue::from_static("hub.test"));
                headers.insert(name.clone(), HeaderValue::from_static("https://hub.test:8983/_fwd/agent/9001/"));
                if let Some(site) = site { headers.insert("sec-fetch-site", site.parse().unwrap()); }
                let allowed = site.is_none() || site == Some("same-origin");
                assert_eq!(recovered_host(&headers, true).is_some(), allowed, "{name} {site:?}");
                assert_eq!(effective_host(&headers, true).as_deref(), Some(if allowed { "hub.test:8983" } else { "hub.test" }));
            }
        }
        for path in ["/", "/login", "/_fwd", "/_fwd-other/", "/other?next=/_fwd/agent/9001/"] {
            let mut headers = HeaderMap::new();
            headers.insert(header::HOST, HeaderValue::from_static("hub.test"));
            headers.insert(header::REFERER, format!("https://hub.test:9000{path}").parse().unwrap());
            headers.insert("sec-fetch-site", HeaderValue::from_static("same-origin"));
            assert!(recovered_host(&headers, true).is_none(), "{path}");
            assert_eq!(effective_host(&headers, true).as_deref(), Some("hub.test"));
        }
    }
    #[test]
    fn effective_host_recovers_only_same_hostname_and_scheme_without_overriding_explicit_ports() {
        for (host, source, expected, accepted) in [
            ("hub.test", "https://hub.test:8983", "hub.test:8983", true),
            ("hub.test", "https://evil.test:8983", "hub.test", false),
            ("hub.test", "https://hub.test.evil:8983", "hub.test", false),
            ("hub.test", "http://hub.test:8983", "hub.test", false),
            ("hub.test", "https://HUB.test:8983", "hub.test", false),
            ("hub.test", "null", "hub.test", false),
            ("hub.test:8983", "https://hub.test:8983", "hub.test:8983", true),
            ("hub.test:8443", "https://hub.test:8983", "hub.test:8443", false),
            ("hub.test:443", "https://hub.test", "hub.test:443", true),
            ("[::1]", "https://[::1]:8983", "[::1]:8983", true),
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(header::HOST, host.parse().unwrap());
            headers.insert(header::ORIGIN, source.parse().unwrap());
            let effective = effective_host(&headers, true).unwrap();
            assert_eq!(effective, expected, "{host} {source}");
            assert_eq!(safe_origin(&headers, &origin(&effective, true).unwrap(), true), accepted, "{host} {source}");
        }
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("hub.test"));
        assert_eq!(effective_host(&headers, true).as_deref(), Some("hub.test"));
        headers.insert(header::REFERER, HeaderValue::from_static("https://hub.test:8983/_fwd/agent/9001/app"));
        let own = origin(&effective_host(&headers, true).unwrap(), true).unwrap();
        assert_eq!(fallback_target("/asset.js", headers[header::REFERER].to_str().unwrap(), &own).as_deref(), Some("/_fwd/agent/9001/asset.js"));
        headers.insert(header::ORIGIN, HeaderValue::from_static("https://evil.test:8983"));
        assert_eq!(effective_host(&headers, true).as_deref(), Some("hub.test"));
        assert!(fallback_target("/asset.js", headers[header::REFERER].to_str().unwrap(), &origin("hub.test", true).unwrap()).is_none());
    }
    #[test]
    fn long_first_byte_deadline_and_https_detection() {
        assert!(FIRST_BYTE_TIMEOUT >= std::time::Duration::from_secs(300));
        for (uri, forwarded, expected) in [("http://hub/", "http", false), ("https://hub/", "http", true), ("http://hub/", "https", true)] {
            let request = Request::builder().uri(uri).header("x-forwarded-proto", forwarded).body(Body::empty()).unwrap();
            assert_eq!(request_is_https(&request), expected);
        }
    }
    #[test]
    fn fallback_is_same_origin_and_excludes_control_and_forward_routes() {
        let own = url::Url::parse("https://hub.test").unwrap();
        assert_eq!(fallback_target("/asset.js?v=1", "https://hub.test/_fwd/agent/9001/app", &own).as_deref(), Some("/_fwd/agent/9001/asset.js?v=1"));
        for referer in ["https://evil.test/_fwd/agent/9001/", "https://hub.test/", "https://hub.test/_fwd/agent/0/", "https://hub.test/_fwd/agent/9001", "", "not a URL"] {
            assert!(fallback_target("/asset.js", referer, &own).is_none());
        }
        for path in ["/ws/agent", "/ws/agent-data", "/_fwd/agent/9002/"] {
            assert!(fallback_target(path, "https://hub.test/_fwd/agent/9001/", &own).is_none());
        }
    }
    #[test]
    fn origin_checks_reject_cross_site_mutations_and_null_origin() {
        let own = url::Url::parse("https://hub.test").unwrap();
        let mut headers = HeaderMap::new();
        assert!(safe_origin(&headers, &own, true));
        headers.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert!(!safe_origin(&headers, &own, true));
        headers.insert("sec-fetch-site", HeaderValue::from_static("same-origin"));
        headers.insert(header::ORIGIN, HeaderValue::from_static("null"));
        assert!(!safe_origin(&headers, &own, true));
        headers.insert(header::ORIGIN, HeaderValue::from_static("https://hub.test"));
        assert!(safe_origin(&headers, &own, true));
    }
    #[test]
    fn fallback_rejects_non_http_referers_before_calling_origin() {
        let own = url::Url::parse("https://hub.test").unwrap();
        let nested = format!("{}https://example.com/", "blob:".repeat(10_000));
        assert!(fallback_target("/api/health", &nested, &own).is_none());
        assert!(fallback_target("/api/health", "data:text/html,x", &own).is_none());
    }
}
