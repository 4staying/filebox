use std::{io, pin::Pin, sync::{Arc, Mutex}};
use axum::{body::{Body, Bytes}, http::{header, HeaderMap, HeaderValue, Method, StatusCode}};
use async_compression::tokio::bufread::{BrotliDecoder, DeflateDecoder, GzipDecoder, ZlibDecoder, ZstdDecoder};
use async_compression::tokio::write::{GzipEncoder, ZstdEncoder};
use async_compression::Level;
use futures_util::StreamExt;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio_util::io::{ReaderStream, StreamReader};
use super::rewrite;

const STREAM_BUF_CAPACITY: usize = 64 * 1024;
const COMPRESS_MIN_BYTES: u64 = 512;

#[derive(Clone, Copy, PartialEq, Eq)]
enum BrowserEncoding {
    Zstd,
    Gzip,
}

fn negotiate_browser_encoding(request: &HeaderMap) -> Option<BrowserEncoding> {
    let mut zstd_q = 0.0f32;
    let mut gzip_q = 0.0f32;
    for value in request.get_all(header::ACCEPT_ENCODING) {
        let Ok(text) = value.to_str() else { continue; };
        for item in text.split(',') {
            let mut parts = item.split(';');
            let coding = parts.next().unwrap_or("").trim();
            if coding.is_empty() {
                continue;
            }
            let mut q = 1.0f32;
            for param in parts {
                let param = param.trim();
                if let Some(val) = param.strip_prefix("q=").or_else(|| param.strip_prefix("Q=")) {
                    if let Ok(parsed) = val.trim().parse::<f32>() {
                        q = parsed.clamp(0.0, 1.0);
                    }
                }
            }
            if coding.eq_ignore_ascii_case("zstd") && q > zstd_q {
                zstd_q = q;
            } else if (coding.eq_ignore_ascii_case("gzip") || coding.eq_ignore_ascii_case("x-gzip")) && q > gzip_q {
                gzip_q = q;
            }
        }
    }
    if zstd_q > 0.0 && zstd_q >= gzip_q {
        Some(BrowserEncoding::Zstd)
    } else if gzip_q > 0.0 {
        Some(BrowserEncoding::Gzip)
    } else if zstd_q > 0.0 {
        Some(BrowserEncoding::Zstd)
    } else {
        None
    }
}

fn is_compressible_mime(mime: &str) -> bool {
    mime.starts_with("text/")
        || matches!(
            mime,
            "application/javascript"
                | "application/x-javascript"
                | "application/ecmascript"
                | "application/json"
                | "application/xml"
                | "application/wasm"
                | "application/manifest+json"
                | "image/svg+xml"
        )
        || mime.ends_with("+json")
        || mime.ends_with("+xml")
}

fn append_vary_accept_encoding(headers: &mut HeaderMap) {
    let already = headers
        .get_all(header::VARY)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|token| {
            let t = token.trim();
            t == "*" || t.eq_ignore_ascii_case("accept-encoding")
        });
    if !already {
        headers.append(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }
}

fn weaken_etag(headers: &mut HeaderMap) {
    if let Some(etag) = headers.get(header::ETAG).and_then(|v| v.to_str().ok()).map(str::to_owned) {
        if !etag.starts_with("W/") && !etag.starts_with("w/") {
            if let Ok(weak) = HeaderValue::from_str(&format!("W/{etag}")) {
                headers.insert(header::ETAG, weak);
            } else {
                headers.remove(header::ETAG);
            }
        }
    }
}

fn maybe_compress_for_browser(
    body: Body,
    headers: &mut HeaderMap,
    method: &Method,
    status: StatusCode,
    request: &HeaderMap,
    mime: &str,
) -> Body {
    if *method == Method::HEAD
        || status.is_informational()
        || matches!(status, StatusCode::NO_CONTENT | StatusCode::NOT_MODIFIED | StatusCode::PARTIAL_CONTENT)
    {
        return body;
    }
    if !is_compressible_mime(mime) {
        return body;
    }
    if let Some(enc) = headers.get(header::CONTENT_ENCODING).and_then(|v| v.to_str().ok()) {
        let trimmed = enc.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("identity") {
            return body;
        }
    }
    if headers
        .get_all(header::CACHE_CONTROL)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|v| v.to_ascii_lowercase().contains("no-transform"))
    {
        return body;
    }
    if let Some(len) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
    {
        if len < COMPRESS_MIN_BYTES {
            return body;
        }
    }
    let Some(encoding) = negotiate_browser_encoding(request) else {
        return body;
    };

    headers.insert(
        header::CONTENT_ENCODING,
        HeaderValue::from_static(match encoding {
            BrowserEncoding::Zstd => "zstd",
            BrowserEncoding::Gzip => "gzip",
        }),
    );
    append_vary_accept_encoding(headers);
    headers.remove(header::CONTENT_LENGTH);
    headers.remove(axum::http::HeaderName::from_static("content-md5"));
    weaken_etag(headers);

    let mut input = body.into_data_stream();
    let stream: Pin<Box<dyn futures_util::Stream<Item = Result<Bytes, io::Error>> + Send>> = match encoding {
        BrowserEncoding::Zstd => Box::pin(async_stream::try_stream! {
            let mut encoder = ZstdEncoder::with_quality(Vec::with_capacity(16 * 1024), Level::Fastest);
            while let Some(chunk) = input.next().await {
                let chunk = chunk.map_err(io::Error::other)?;
                if chunk.is_empty() { continue; }
                encoder.write_all(&chunk).await?;
                encoder.flush().await?;
                let out = std::mem::take(encoder.get_mut());
                if !out.is_empty() {
                    yield Bytes::from(out);
                }
            }
            encoder.shutdown().await?;
            let out = std::mem::take(encoder.get_mut());
            if !out.is_empty() {
                yield Bytes::from(out);
            }
        }),
        BrowserEncoding::Gzip => Box::pin(async_stream::try_stream! {
            let mut encoder = GzipEncoder::with_quality(Vec::with_capacity(16 * 1024), Level::Fastest);
            while let Some(chunk) = input.next().await {
                let chunk = chunk.map_err(io::Error::other)?;
                if chunk.is_empty() { continue; }
                encoder.write_all(&chunk).await?;
                encoder.flush().await?;
                let out = std::mem::take(encoder.get_mut());
                if !out.is_empty() {
                    yield Bytes::from(out);
                }
            }
            encoder.shutdown().await?;
            let out = std::mem::take(encoder.get_mut());
            if !out.is_empty() {
                yield Bytes::from(out);
            }
        }),
    };
    Body::from_stream(stream)
}

fn streaming_mime(mime: &str) -> bool {
    ["text/event-stream", "application/x-ndjson", "application/ndjson",
        "application/json-seq", "application/stream+json"]
        .iter().any(|kind| mime.eq_ignore_ascii_case(kind))
}

pub(super) fn streaming_request(headers: &HeaderMap) -> bool {
    headers.get_all(header::ACCEPT).iter().filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(',')).any(|item| {
            let mut parts = item.split(';');
            streaming_mime(parts.next().unwrap_or_default().trim()) && !parts.any(|param| {
                param.split_once('=').is_some_and(|(key, value)| {
                    key.trim().eq_ignore_ascii_case("q") && value.trim().parse::<f32>() == Ok(0.0)
                })
            })
        })
}

pub(super) fn streaming_response(headers: &HeaderMap) -> bool {
    headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok())
        .is_some_and(|v| streaming_mime(v.split(';').next().unwrap_or_default().trim()))
}

pub(super) fn document(method: &Method, headers: &HeaderMap) -> bool {
    if *method == Method::HEAD { return false; }
    if let Some(dest) = headers.get("sec-fetch-dest") { return matches!(dest.as_bytes(), b"document" | b"iframe" | b"frame"); }
    *method == Method::GET && !headers.contains_key("x-requested-with") && !headers.contains_key("hx-request")
        && headers.get(header::ACCEPT).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().contains("text/html"))
}

pub(super) fn transform(body: Body, headers: &mut HeaderMap, method: &Method, status: StatusCode, request: &HeaderMap, (prefix, host, port, signer): (String, String, u16, Option<super::manifest::Signer>)) -> Body {
    if *method == Method::HEAD || status.is_informational() || matches!(status, StatusCode::NO_CONTENT | StatusCode::NOT_MODIFIED | StatusCode::PARTIAL_CONTENT) { return body; }
    let mime = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if streaming_mime(&mime) {
        // A reverse proxy can otherwise hold the first events until its
        // buffer fills, longer than the client's connection watchdog.
        headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store, no-transform"));
        return body;
    }
    let html = mime == "text/html" && document(method, request);
    // The SPA child changes its document URL before the HTML parser loads
    // assets, so it cannot rely on the normal forwarded Referer fallback.
    let spa_frame = html && request.get("sec-fetch-dest").is_none_or(|v| v == "iframe")
        && request.get(header::REFERER).and_then(|v| v.to_str().ok()).and_then(|s| url::Url::parse(s).ok())
            .is_some_and(|r| matches!(r.scheme(), "http" | "https")
                && r.path().starts_with(&format!("{prefix}/__filebox_spa/"))
                && signer.as_ref().is_some_and(|s| r.origin() == s.base.origin()));
    let worker = request.get("sec-fetch-dest").is_some_and(|v| matches!(v.as_bytes(), b"worker" | b"sharedworker"))
        && matches!(mime.as_str(), "application/javascript" | "text/javascript" | "application/x-javascript" | "application/ecmascript" | "text/ecmascript");
    if !html && !worker {
        return maybe_compress_for_browser(body, headers, method, status, request, &mime);
    }
    let encoding = match headers.get(header::CONTENT_ENCODING) { Some(v) => match v.to_str() { Ok(v) => v.to_ascii_lowercase(), Err(_) => return body }, None => String::new() };
    let encodings: Vec<_> = encoding.split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).collect();
    if encodings.iter().any(|v| !matches!(v.as_str(), "identity" | "gzip" | "x-gzip" | "deflate" | "br" | "zstd")) { return body; }
    rewrite::injection_headers(headers, html);
    if html { headers.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap()); }
    let input = body.into_data_stream().map(|v| v.map_err(io::Error::other));
    let mut reader: Pin<Box<dyn AsyncRead + Send>> = Box::pin(StreamReader::new(input));
    let output: Pin<Box<dyn futures_util::Stream<Item = Result<Bytes, io::Error>> + Send>> = Box::pin(async_stream::try_stream! {
        for encoding in encodings.iter().rev() {
            let mut buffered = BufReader::with_capacity(STREAM_BUF_CAPACITY, reader);
            reader = match encoding.as_str() {
                "gzip" | "x-gzip" => { let mut decoder = GzipDecoder::new(buffered); decoder.multiple_members(true); Box::pin(decoder) }
                "deflate" => {
                    let mut bytes = [0; 2];
                    buffered.read_exact(&mut bytes).await?;
                    let zlib = bytes[0] & 15 == 8 && bytes[0] >> 4 <= 7 && u16::from_be_bytes(bytes) % 31 == 0;
                    let buffered = BufReader::with_capacity(STREAM_BUF_CAPACITY, std::io::Cursor::new(bytes).chain(buffered));
                    if zlib { Box::pin(ZlibDecoder::new(buffered)) } else { Box::pin(DeflateDecoder::new(buffered)) }
                }
                "br" => Box::pin(BrotliDecoder::new(buffered)),
                "zstd" => { let mut decoder = ZstdDecoder::new(buffered); decoder.multiple_members(true); Box::pin(decoder) }
                _ => Box::pin(buffered),
            };
        }
        let mut input = ReaderStream::with_capacity(reader, STREAM_BUF_CAPACITY);
        if worker {
            yield Bytes::from_static(rewrite::WORKER_SHIM.as_bytes());
            let mut start = Vec::new();
            while start.len() < 5 {
                match input.next().await { Some(bytes) => start.extend_from_slice(&bytes?), None => break }
            }
            let offset = if start.starts_with(&[0xef, 0xbb, 0xbf]) { 3 } else { 0 };
            if start.get(offset..offset + 2) == Some(b"#!") { start[offset..offset + 2].copy_from_slice(b"//"); }
            if !start.is_empty() { yield Bytes::from(start); }
            while let Some(bytes) = input.next().await { yield bytes?; }
        } else {
            let output = Arc::new(Mutex::new(Vec::with_capacity(STREAM_BUF_CAPACITY)));
            let sink = output.clone();
            let mut rewriter = rewrite::html_rewriter((prefix, host, port, signer), spa_frame, move |bytes| sink.lock().unwrap().extend_from_slice(bytes));
            let mut pending = Vec::new();
            let mut injected = false;
            while let Some(bytes) = input.next().await {
                let bytes = bytes?;
                if injected { rewriter.write(&bytes).map_err(io::Error::other)?; }
                else {
                    let count = bytes.len().min(rewrite::HTML_LIMIT - pending.len());
                    pending.extend_from_slice(&bytes[..count]);
                    if let Some(position) = rewrite::insertion(&pending, pending.len() == rewrite::HTML_LIMIT) {
                        rewriter.write(&pending[..position]).map_err(io::Error::other)?;
                        rewriter.write(b"<script>").map_err(io::Error::other)?;
                        rewriter.write(rewrite::SHIM.as_bytes()).map_err(io::Error::other)?;
                        rewriter.write(b"</script>").map_err(io::Error::other)?;
                        rewriter.write(&pending[position..]).map_err(io::Error::other)?;
                        rewriter.write(&bytes[count..]).map_err(io::Error::other)?;
                        injected = true;
                        pending.clear();
                    }
                }
                let bytes = std::mem::take(&mut *output.lock().unwrap());
                if !bytes.is_empty() { yield Bytes::from(bytes); }
            }
            if !injected {
                let position = rewrite::insertion(&pending, true).unwrap_or(pending.len());
                rewriter.write(&pending[..position]).map_err(io::Error::other)?;
                rewriter.write(b"<script>").map_err(io::Error::other)?;
                rewriter.write(rewrite::SHIM.as_bytes()).map_err(io::Error::other)?;
                rewriter.write(b"</script>").map_err(io::Error::other)?;
                rewriter.write(&pending[position..]).map_err(io::Error::other)?;
            }
            rewriter.end().map_err(io::Error::other)?;
            let bytes = std::mem::take(&mut *output.lock().unwrap());
            if !bytes.is_empty() { yield Bytes::from(bytes); }
        }
    });
    maybe_compress_for_browser(Body::from_stream(output), headers, method, status, request, &mime)
}

#[cfg(test)]
#[path = "body_tests.rs"]
mod tests;
