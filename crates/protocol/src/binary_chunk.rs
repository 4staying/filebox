//! Compact binary WebSocket framing for `FileChunk` replies with opportunistic
//! zstd compression.
//!
//! Replaces Base64-inside-JSON text frames on the Hub↔Agent WebSocket when
//! both peers advertise `capabilities.binary_file_chunks`. This removes the
//! +33.3% Base64 wire expansion, avoids JSON DOM parsing on the Hub's shared
//! WS read loop, and transparently compresses text/code/CSV/log/HTML payloads
//! at zstd level 1 when compression saves at least 10%.

use thiserror::Error;

pub const BINARY_FILE_CHUNK_VERSION: u8 = 1;

const FLAG_DONE: u8 = 1 << 0;
const FLAG_COMPRESSED: u8 = 1 << 1;
const FLAG_HAS_FILE_SIZE: u8 = 1 << 2;
const FLAG_HAS_MODIFIED: u8 = 1 << 3;
const FLAG_HAS_ERROR: u8 = 1 << 4;
const KNOWN_FLAGS: u8 =
    FLAG_DONE | FLAG_COMPRESSED | FLAG_HAS_FILE_SIZE | FLAG_HAS_MODIFIED | FLAG_HAS_ERROR;

/// Minimum fixed header: version (1) + flags (1) + req_id_len (2) + offset (8).
const FIXED_HEADER_LEN: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedFileChunk {
    pub req_id: String,
    pub offset: u64,
    pub data: Vec<u8>,
    pub done: bool,
    pub error: Option<String>,
    pub file_size: Option<u64>,
    pub modified: Option<String>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum BinaryChunkError {
    #[error("truncated or malformed binary file chunk header")]
    Header,
    #[error("unsupported binary file chunk version or flags")]
    Unsupported,
    #[error("invalid UTF-8 in binary file chunk metadata")]
    Utf8,
    #[error("metadata field exceeds u16 length limit")]
    FieldTooLong,
    #[error("binary file chunk payload exceeds size limit")]
    TooLarge,
    #[error("binary file chunk compression/decompression failed")]
    Compression,
}

/// Skip spending CPU on zstd for formats that are already tightly compressed.
pub fn should_try_compress(path: &str, data_len: usize) -> bool {
    if data_len < 1024 {
        return false;
    }
    let ext = match path.rsplit('.').next() {
        Some(ext) if ext.len() < path.len() => ext,
        _ => return true,
    };
    !matches!(
        ext.to_ascii_lowercase().as_str(),
        "zip"
            | "gz"
            | "tgz"
            | "xz"
            | "bz2"
            | "zst"
            | "zstd"
            | "7z"
            | "rar"
            | "lz4"
            | "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "gif"
            | "avif"
            | "heic"
            | "mp4"
            | "mkv"
            | "mov"
            | "webm"
            | "avi"
            | "mp3"
            | "aac"
            | "ogg"
            | "opus"
            | "flac"
            | "woff2"
            | "woff"
            | "br"
    )
}

#[allow(clippy::too_many_arguments)]
pub fn encode_file_chunk(
    req_id: &str,
    offset: u64,
    data: &[u8],
    done: bool,
    error: Option<&str>,
    file_size: Option<u64>,
    modified: Option<&str>,
    try_compress: bool,
) -> Result<Vec<u8>, BinaryChunkError> {
    let req_id_bytes = req_id.as_bytes();
    let req_id_len = u16::try_from(req_id_bytes.len()).map_err(|_| BinaryChunkError::FieldTooLong)?;

    let modified_bytes = modified.map(str::as_bytes);
    let modified_len = match modified_bytes {
        Some(b) => Some(u16::try_from(b.len()).map_err(|_| BinaryChunkError::FieldTooLong)?),
        None => None,
    };

    let error_bytes = error.map(str::as_bytes);
    let error_len = match error_bytes {
        Some(b) => Some(u16::try_from(b.len()).map_err(|_| BinaryChunkError::FieldTooLong)?),
        None => None,
    };

    let mut flags = 0u8;
    if done {
        flags |= FLAG_DONE;
    }
    if file_size.is_some() {
        flags |= FLAG_HAS_FILE_SIZE;
    }
    if modified_bytes.is_some() {
        flags |= FLAG_HAS_MODIFIED;
    }
    if error_bytes.is_some() {
        flags |= FLAG_HAS_ERROR;
    }

    let compressed_buf = if try_compress && data.len() >= 1024 {
        let compressed = zstd::bulk::compress(data, 1).map_err(|_| BinaryChunkError::Compression)?;
        if compressed.len() * 10 <= data.len() * 9 {
            flags |= FLAG_COMPRESSED;
            Some(compressed)
        } else {
            None
        }
    } else {
        None
    };

    let payload = compressed_buf.as_deref().unwrap_or(data);

    let header_len = FIXED_HEADER_LEN
        + req_id_bytes.len()
        + if file_size.is_some() { 8 } else { 0 }
        + modified_bytes.map_or(0, |b| 2 + b.len())
        + error_bytes.map_or(0, |b| 2 + b.len());

    let mut out = Vec::with_capacity(header_len + payload.len());
    out.push(BINARY_FILE_CHUNK_VERSION);
    out.push(flags);
    out.extend_from_slice(&req_id_len.to_be_bytes());
    out.extend_from_slice(&offset.to_be_bytes());
    out.extend_from_slice(req_id_bytes);
    if let Some(size) = file_size {
        out.extend_from_slice(&size.to_be_bytes());
    }
    if let (Some(len), Some(bytes)) = (modified_len, modified_bytes) {
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(bytes);
    }
    if let (Some(len), Some(bytes)) = (error_len, error_bytes) {
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(bytes);
    }
    out.extend_from_slice(payload);
    Ok(out)
}

/// Zero-allocation, O(1) peek of `req_id` from a binary `FileChunk` frame.
/// Used by the Hub's shared WebSocket read loop to route binary frames
/// without parsing or decompressing the payload.
pub fn peek_req_id(frame: &[u8]) -> Option<&str> {
    if frame.len() < FIXED_HEADER_LEN {
        return None;
    }
    if frame[0] != BINARY_FILE_CHUNK_VERSION || (frame[1] & !KNOWN_FLAGS) != 0 {
        return None;
    }
    let req_id_len = u16::from_be_bytes([frame[2], frame[3]]) as usize;
    let end = FIXED_HEADER_LEN.checked_add(req_id_len)?;
    if frame.len() < end {
        return None;
    }
    std::str::from_utf8(&frame[FIXED_HEADER_LEN..end]).ok()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedFileChunkHeader {
    pub req_id: String,
    pub offset: u64,
    pub done: bool,
    pub compressed: bool,
    pub error: Option<String>,
    pub file_size: Option<u64>,
    pub modified: Option<String>,
    pub payload_offset: usize,
}

/// Parse only the binary `FileChunk` header and return the byte offset where
/// the payload begins. Allows zero-copy slicing (`Bytes::slice(payload_offset..)`)
/// for uncompressed chunks while sharing identical validation with
/// [`decode_file_chunk`].
pub fn decode_file_chunk_header(frame: &[u8]) -> Result<DecodedFileChunkHeader, BinaryChunkError> {
    if frame.len() < FIXED_HEADER_LEN {
        return Err(BinaryChunkError::Header);
    }
    if frame[0] != BINARY_FILE_CHUNK_VERSION {
        return Err(BinaryChunkError::Unsupported);
    }
    let flags = frame[1];
    if (flags & !KNOWN_FLAGS) != 0 {
        return Err(BinaryChunkError::Unsupported);
    }
    let req_id_len = u16::from_be_bytes([frame[2], frame[3]]) as usize;
    let offset = u64::from_be_bytes(frame[4..12].try_into().unwrap());

    let mut pos = FIXED_HEADER_LEN;
    let req_id_end = pos.checked_add(req_id_len).ok_or(BinaryChunkError::Header)?;
    if frame.len() < req_id_end {
        return Err(BinaryChunkError::Header);
    }
    let req_id = std::str::from_utf8(&frame[pos..req_id_end])
        .map_err(|_| BinaryChunkError::Utf8)?
        .to_string();
    pos = req_id_end;

    let file_size = if (flags & FLAG_HAS_FILE_SIZE) != 0 {
        let end = pos.checked_add(8).ok_or(BinaryChunkError::Header)?;
        if frame.len() < end {
            return Err(BinaryChunkError::Header);
        }
        let size = u64::from_be_bytes(frame[pos..end].try_into().unwrap());
        pos = end;
        Some(size)
    } else {
        None
    };

    let modified = if (flags & FLAG_HAS_MODIFIED) != 0 {
        let len_end = pos.checked_add(2).ok_or(BinaryChunkError::Header)?;
        if frame.len() < len_end {
            return Err(BinaryChunkError::Header);
        }
        let len = u16::from_be_bytes([frame[pos], frame[pos + 1]]) as usize;
        pos = len_end;
        let end = pos.checked_add(len).ok_or(BinaryChunkError::Header)?;
        if frame.len() < end {
            return Err(BinaryChunkError::Header);
        }
        let s = std::str::from_utf8(&frame[pos..end])
            .map_err(|_| BinaryChunkError::Utf8)?
            .to_string();
        pos = end;
        Some(s)
    } else {
        None
    };

    let error = if (flags & FLAG_HAS_ERROR) != 0 {
        let len_end = pos.checked_add(2).ok_or(BinaryChunkError::Header)?;
        if frame.len() < len_end {
            return Err(BinaryChunkError::Header);
        }
        let len = u16::from_be_bytes([frame[pos], frame[pos + 1]]) as usize;
        pos = len_end;
        let end = pos.checked_add(len).ok_or(BinaryChunkError::Header)?;
        if frame.len() < end {
            return Err(BinaryChunkError::Header);
        }
        let s = std::str::from_utf8(&frame[pos..end])
            .map_err(|_| BinaryChunkError::Utf8)?
            .to_string();
        pos = end;
        Some(s)
    } else {
        None
    };

    Ok(DecodedFileChunkHeader {
        req_id,
        offset,
        done: (flags & FLAG_DONE) != 0,
        compressed: (flags & FLAG_COMPRESSED) != 0,
        error,
        file_size,
        modified,
        payload_offset: pos,
    })
}

/// Decompress a zstd-compressed payload slice with strict size-bomb bounds.
pub fn decompress_payload(payload: &[u8], max_raw_bytes: usize) -> Result<Vec<u8>, BinaryChunkError> {
    let frame_size = zstd::zstd_safe::find_frame_compressed_size(payload)
        .map_err(|_| BinaryChunkError::Compression)?;
    if frame_size != payload.len() {
        return Err(BinaryChunkError::Compression);
    }
    let decoded = zstd::bulk::decompress(payload, max_raw_bytes.saturating_add(1))
        .map_err(|_| BinaryChunkError::Compression)?;
    if decoded.len() > max_raw_bytes {
        return Err(BinaryChunkError::TooLarge);
    }
    Ok(decoded)
}

pub fn decode_file_chunk(
    frame: &[u8],
    max_raw_bytes: usize,
) -> Result<DecodedFileChunk, BinaryChunkError> {
    let header = decode_file_chunk_header(frame)?;
    let payload = &frame[header.payload_offset..];
    let data = if header.compressed {
        decompress_payload(payload, max_raw_bytes)?
    } else {
        if payload.len() > max_raw_bytes {
            return Err(BinaryChunkError::TooLarge);
        }
        payload.to_vec()
    };

    Ok(DecodedFileChunk {
        req_id: header.req_id,
        offset: header.offset,
        data,
        done: header.done,
        error: header.error,
        file_size: header.file_size,
        modified: header.modified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_raw_compressed_and_error_chunks() {
        // Compressible text payload uses zstd and shrinks dramatically.
        let text = b"line of csv data,12345,67890,abcdef\n".repeat(400);
        let encoded = encode_file_chunk(
            "file_abc",
            1024,
            &text,
            false,
            None,
            Some(999_999),
            Some("2026-01-01T00:00:00Z"),
            true,
        )
        .unwrap();
        assert!(encoded.len() < text.len() / 5, "compressible payload should shrink");
        assert_eq!(peek_req_id(&encoded), Some("file_abc"));
        let decoded = decode_file_chunk(&encoded, 4 * 1024 * 1024).unwrap();
        assert_eq!(decoded.req_id, "file_abc");
        assert_eq!(decoded.offset, 1024);
        assert_eq!(decoded.data, text);
        assert!(!decoded.done);
        assert_eq!(decoded.error, None);
        assert_eq!(decoded.file_size, Some(999_999));
        assert_eq!(decoded.modified.as_deref(), Some("2026-01-01T00:00:00Z"));

        // Incompressible payload stays raw without FLAG_COMPRESSED.
        let mut pseudo_random = Vec::with_capacity(8192);
        let mut x = 0x1234_5678_9abc_def0u64;
        for _ in 0..8192 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            pseudo_random.push((x & 0xff) as u8);
        }
        let encoded_raw = encode_file_chunk(
            "file_raw",
            0,
            &pseudo_random,
            true,
            None,
            Some(8192),
            None,
            true,
        )
        .unwrap();
        assert_eq!(encoded_raw[1] & FLAG_COMPRESSED, 0);
        let decoded_raw = decode_file_chunk(&encoded_raw, 4 * 1024 * 1024).unwrap();
        assert_eq!(decoded_raw.data, pseudo_random);
        assert!(decoded_raw.done);
        assert_eq!(decoded_raw.modified, None);

        // Error frame with empty data.
        let encoded_err = encode_file_chunk(
            "file_err",
            0,
            &[],
            true,
            Some("Access denied: sensitive file"),
            None,
            None,
            true,
        )
        .unwrap();
        let decoded_err = decode_file_chunk(&encoded_err, 4 * 1024 * 1024).unwrap();
        assert_eq!(decoded_err.error.as_deref(), Some("Access denied: sensitive file"));
        assert!(decoded_err.data.is_empty());
        assert!(decoded_err.done);
    }

    #[test]
    fn rejects_compression_bombs_and_malformed_headers() {
        let big = vec![b'A'; 4096];
        let encoded = encode_file_chunk("r1", 0, &big, true, None, Some(4096), None, true).unwrap();
        assert_eq!(decode_file_chunk(&encoded, 1024), Err(BinaryChunkError::Compression));

        let raw_big = encode_file_chunk("r1", 0, &big, true, None, Some(4096), None, false).unwrap();
        assert_eq!(decode_file_chunk(&raw_big, 1024), Err(BinaryChunkError::TooLarge));

        for bad in [
            vec![],
            vec![1, 0, 0],
            vec![2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            vec![1, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            vec![1, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, b'a'],
        ] {
            assert!(decode_file_chunk(&bad, 4096).is_err());
        }
    }

    #[test]
    fn should_try_compress_skips_already_compressed_extensions() {
        assert!(!should_try_compress("archive.tar.gz", 65536));
        assert!(!should_try_compress("photo.JPG", 65536));
        assert!(!should_try_compress("small.txt", 512));
        assert!(should_try_compress("data.csv", 65536));
        assert!(should_try_compress("report.pdf", 65536));
        assert!(should_try_compress("README", 65536));
    }
}
