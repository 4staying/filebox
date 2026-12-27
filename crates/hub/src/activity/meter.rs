//! Count browser-side payloads when HTTP polls a frame or upgraded I/O
//! actually advances. No buffer copies, locks, timers or disk I/O per chunk.
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Arc;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::response::Response;
use http_body_util::BodyExt;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

use super::Bytes;

#[derive(Default)]
pub(super) struct Counters {
    file_out: AtomicU64,
    file_in: AtomicU64,
    web_out: AtomicU64,
    web_in: AtomicU64,
    pub tabs: AtomicU64,
}

impl Counters {
    pub fn read(&self) -> Bytes {
        Bytes {
            file_out: self.file_out.load(Relaxed), file_in: self.file_in.load(Relaxed),
            web_out: self.web_out.load(Relaxed), web_in: self.web_in.load(Relaxed),
        }
    }
}

pub(crate) struct Tab(pub(super) Arc<Counters>);

impl Drop for Tab {
    fn drop(&mut self) {
        self.0.tabs.fetch_sub(1, Relaxed);
    }
}

#[derive(Clone)]
pub(crate) struct Meter {
    pub(super) global: Arc<Counters>,
    pub(super) browser: Option<Arc<Counters>>,
    pub(super) agent: Option<Arc<Counters>>,
}

impl Meter {
    fn count(&self, field: fn(&Counters) -> &AtomicU64, size: usize) {
        field(&self.global).fetch_add(size as u64, Relaxed);
        if let Some(browser) = &self.browser { field(browser).fetch_add(size as u64, Relaxed); }
        if let Some(agent) = &self.agent { field(agent).fetch_add(size as u64, Relaxed); }
    }

    fn body(self, body: Body, field: fn(&Counters) -> &AtomicU64) -> Body {
        Body::new(body.map_frame(move |frame| {
            if let Some(bytes) = frame.data_ref() { self.count(field, bytes.len()); }
            frame
        }))
    }

    // Measure the Hub's HTTP output. Count a frame once when polled,
    // even if cancellation later discards part of it in the transport.
    // Do not charge the declared length, producer queue or Agent prefetch.
    pub fn file_response(self, response: Response) -> Response {
        if response.status().is_success() {
            response.map(|body| self.body(body, |c| &c.file_out))
        } else {
            response
        }
    }

    pub fn upload(self, body: Body) -> Body {
        self.body(body, |c| &c.file_in)
    }

    pub fn web_request(self, body: Body) -> Body {
        self.body(body, |c| &c.web_in)
    }

    pub fn web_response(self, body: Body) -> Body {
        self.body(body, |c| &c.web_out)
    }

    pub fn upgraded<T: AsyncRead + AsyncWrite + Unpin>(self, io: T) -> impl AsyncRead + AsyncWrite + Unpin {
        BrowserIo { meter: self, io }
    }
}

struct BrowserIo<T> {
    meter: Meter,
    io: T,
}

impl<T: AsyncRead + Unpin> AsyncRead for BrowserIo<T> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        std::task::ready!(Pin::new(&mut self.io).poll_read(cx, buf))?;
        self.meter.count(|c| &c.web_in, buf.filled().len() - before);
        Poll::Ready(Ok(()))
    }
}

impl<T: AsyncWrite + Unpin> AsyncWrite for BrowserIo<T> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        let written = std::task::ready!(Pin::new(&mut self.io).poll_write(cx, buf))?;
        self.meter.count(|c| &c.web_out, written);
        Poll::Ready(Ok(written))
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}
