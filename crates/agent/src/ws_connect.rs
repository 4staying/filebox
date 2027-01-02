//! Shared WebSocket connector supporting both standard TCP/TLS URLs and
//! private Unix domain sockets forwarded by the Hub's SSH reverse tunnel.

use std::pin::Pin;
use std::task::{Context, Poll};

use futures_util::{Sink, Stream};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::Response;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{connect_async_with_config, MaybeTlsStream, WebSocketStream};

type BoxError = Box<dyn std::error::Error + Send + Sync>;

pub enum HubWebSocket {
    Tcp(WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>),
    #[cfg(unix)]
    Unix(WebSocketStream<tokio::net::UnixStream>),
}

impl Stream for HubWebSocket {
    type Item = Result<Message, WsError>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.get_mut() {
            Self::Tcp(ws) => Pin::new(ws).poll_next(cx),
            #[cfg(unix)]
            Self::Unix(ws) => Pin::new(ws).poll_next(cx),
        }
    }
}

impl Sink<Message> for HubWebSocket {
    type Error = WsError;

    fn poll_ready(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        match self.get_mut() {
            Self::Tcp(ws) => Pin::new(ws).poll_ready(cx),
            #[cfg(unix)]
            Self::Unix(ws) => Pin::new(ws).poll_ready(cx),
        }
    }

    fn start_send(self: Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
        match self.get_mut() {
            Self::Tcp(ws) => Pin::new(ws).start_send(item),
            #[cfg(unix)]
            Self::Unix(ws) => Pin::new(ws).start_send(item),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        match self.get_mut() {
            Self::Tcp(ws) => Pin::new(ws).poll_flush(cx),
            #[cfg(unix)]
            Self::Unix(ws) => Pin::new(ws).poll_flush(cx),
        }
    }

    fn poll_close(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        match self.get_mut() {
            Self::Tcp(ws) => Pin::new(ws).poll_close(cx),
            #[cfg(unix)]
            Self::Unix(ws) => Pin::new(ws).poll_close(cx),
        }
    }
}

/// Parse an internal `unix://<abs_path>/ws/<agent|agent-data>` URL into
/// `(socket_path, ws_request_url)`.
pub fn parse_unix_ws_url(url: &str) -> Option<(&str, String)> {
    let rest = url.strip_prefix("unix://")?;
    let (socket_path, route) = rest.rsplit_once("/ws/")?;
    if !matches!(route, "agent" | "agent-data") || !socket_path.starts_with('/') {
        return None;
    }
    Some((socket_path, format!("ws://localhost/ws/{route}")))
}

pub fn is_unix_hub_url(url: &str) -> bool {
    url.strip_prefix("unix://")
        .is_some_and(|path| path.starts_with('/'))
}

pub async fn connect_hub_ws(
    url: &str,
    headers: &[(&str, &str)],
    ws_config: Option<WebSocketConfig>,
) -> Result<(HubWebSocket, Response<Option<Vec<u8>>>), BoxError> {
    if let Some((socket_path, http_ws_url)) = parse_unix_ws_url(url) {
        #[cfg(unix)]
        {
            let stream = tokio::net::UnixStream::connect(socket_path).await?;
            let mut request = http_ws_url.into_client_request()?;
            for (name, value) in headers {
                request.headers_mut().insert(
                    tokio_tungstenite::tungstenite::http::header::HeaderName::from_bytes(name.as_bytes())?,
                    value.parse()?,
                );
            }
            let (ws, response) =
                tokio_tungstenite::client_async_with_config(request, stream, ws_config).await?;
            return Ok((HubWebSocket::Unix(ws), response));
        }
        #[cfg(not(unix))]
        {
            let _ = (socket_path, http_ws_url, headers, ws_config);
            return Err(Box::new(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "Unix domain socket SSH tunnels are not supported on this platform",
            )));
        }
    }

    let mut request = url.into_client_request()?;
    for (name, value) in headers {
        request.headers_mut().insert(
            tokio_tungstenite::tungstenite::http::header::HeaderName::from_bytes(name.as_bytes())?,
            value.parse()?,
        );
    }
    let (ws, response) = connect_async_with_config(request, ws_config, true).await?;
    Ok((HubWebSocket::Tcp(ws), response))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_internal_unix_ws_urls_only_for_valid_routes() {
        assert_eq!(
            parse_unix_ws_url("unix:///home/me/.local/share/filebox/hub.sock/ws/agent"),
            Some((
                "/home/me/.local/share/filebox/hub.sock",
                "ws://localhost/ws/agent".to_string(),
            ))
        );
        assert_eq!(
            parse_unix_ws_url("unix:///home/me/.local/share/filebox/hub.sock/ws/agent-data"),
            Some((
                "/home/me/.local/share/filebox/hub.sock",
                "ws://localhost/ws/agent-data".to_string(),
            ))
        );
        assert!(parse_unix_ws_url("wss://hub.example.com/ws/agent").is_none());
        assert!(parse_unix_ws_url("unix://relative.sock/ws/agent").is_none());
        assert!(parse_unix_ws_url("unix:///home/me/hub.sock/ws/other").is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn connects_and_exchanges_messages_over_unix_domain_socket() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::accept_async;

        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("hub.sock");
        let listener = tokio::net::UnixListener::bind(&sock).unwrap();

        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = accept_async(stream).await.unwrap();
            let msg = ws.next().await.unwrap().unwrap();
            ws.send(msg).await.unwrap();
        });

        let url = format!("unix://{}/ws/agent", sock.display());
        let (mut client, _) =
            connect_hub_ws(&url, &[("x-filebox-agent", "test")], None)
                .await
                .unwrap();
        client.send(Message::Text("hello".into())).await.unwrap();
        let echoed = client.next().await.unwrap().unwrap();
        assert_eq!(echoed, Message::Text("hello".into()));
        server.await.unwrap();
    }
}
