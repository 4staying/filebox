//! Binary multiplexing wire format for persistent WebSocket port-forward lanes.
//!
//! Frame layout (7-byte fixed header + variable payload):
//! - `[0]`    `version`   = `MUX_VERSION` (`2`, distinct from legacy `tunnel` v1)
//! - `[1]`    `kind`      = `MuxKind` discriminant
//! - `[2]`    `flags`     = bit 0 (`FLAG_COMPRESSED`): zstd-compressed `Data` payload
//! - `[3..7]` `stream_id` = big-endian `u32` (`0` for lane-level control frames)
//! - `[7..]`  `payload`   = kind-specific bytes
//!
//! Design goals for weak/high-RTT networks under high concurrency:
//! - 0-RTT stream open (`Open` + initial `Data` can be coalesced in the same TCP packet).
//! - Per-stream credit-based flow control (`WindowUpdate`) prevents bufferbloat and OOM.
//! - O(1) header inspection (`decode_header`) lets the shared WebSocket read loop route
//!   frames directly to per-stream queues without decompressing or copying on the hot loop.
//! - Thread-local reusable zstd contexts + adaptive per-stream compressibility skipping
//!   maximize compression savings on HTML/JS/JSON/text while spending near-zero CPU on
//!   already-compressed media/archives.

use std::cell::RefCell;

use crate::tunnel::FrameError;

pub const MUX_VERSION: u8 = 2;
pub const MUX_HEADER_LEN: usize = 7;
pub const MUX_MAX_DATA_CHUNK: usize = 64 * 1024;
pub const MUX_MAX_WS_MESSAGE: usize = 128 * 1024;

/// Initial per-stream receive window (1 MiB) — supports 5 MB/s over 200ms RTT out of the box.
pub const MUX_INITIAL_WINDOW: u32 = 1024 * 1024;
/// Maximum auto-tuned per-stream receive window (4 MiB) for sustained high-BDP transfers.
pub const MUX_MAX_WINDOW: u32 = 4 * 1024 * 1024;
/// Payloads at or below this size receive interactive scheduling priority over bulk chunks.
pub const MUX_INTERACTIVE_THRESHOLD: usize = 4 * 1024;

pub const FLAG_COMPRESSED: u8 = 1;

pub const RST_CLOSED: u8 = 0;
pub const RST_REFUSED: u8 = 1;
pub const RST_PORT_NOT_TRUSTED: u8 = 2;
pub const RST_NOT_ALLOWED: u8 = 3;
pub const RST_DISABLED: u8 = 4;
pub const RST_BUSY: u8 = 5;
pub const RST_FLOW_CONTROL: u8 = 6;

const COMPRESS_MIN_LEN: usize = 512;
const PROBE_INCOMPRESSIBLE_MIN_LEN: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum MuxKind {
    Data = 0,
    Open = 1,
    Fin = 2,
    Rst = 3,
    WindowUpdate = 4,
    LaneReady = 5,
}

impl MuxKind {
    #[inline]
    pub fn from_byte(byte: u8) -> Result<Self, FrameError> {
        match byte {
            0 => Ok(Self::Data),
            1 => Ok(Self::Open),
            2 => Ok(Self::Fin),
            3 => Ok(Self::Rst),
            4 => Ok(Self::WindowUpdate),
            5 => Ok(Self::LaneReady),
            _ => Err(FrameError::Type),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MuxHeader {
    pub kind: MuxKind,
    pub flags: u8,
    pub stream_id: u32,
}

impl MuxHeader {
    #[inline]
    pub fn is_compressed(&self) -> bool {
        (self.flags & FLAG_COMPRESSED) != 0
    }
}

thread_local! {
    static MUX_COMPRESSOR: RefCell<Option<zstd::bulk::Compressor<'static>>> = const { RefCell::new(None) };
    static MUX_DECOMPRESSOR: RefCell<Option<zstd::bulk::Decompressor<'static>>> = const { RefCell::new(None) };
}

fn compress_into(data: &[u8], dst: &mut [u8]) -> Result<Option<usize>, FrameError> {
    MUX_COMPRESSOR.with(|cell| {
        let mut slot = cell.borrow_mut();
        let compressor = match slot.as_mut() {
            Some(c) => c,
            None => {
                let c = zstd::bulk::Compressor::new(1).map_err(|_| FrameError::Compression)?;
                slot.insert(c)
            }
        };
        match compressor.compress_to_buffer(data, dst) {
            Ok(written) => Ok(Some(written)),
            Err(_) => Ok(None),
        }
    })
}

/// Decompresses a zstd-compressed mux `Data` payload using a thread-local reusable context.
pub fn decompress_data(payload: &[u8]) -> Result<Vec<u8>, FrameError> {
    let size = zstd::zstd_safe::find_frame_compressed_size(payload)
        .map_err(|_| FrameError::Compression)?;
    if size != payload.len() {
        return Err(FrameError::Compression);
    }
    let decoded = MUX_DECOMPRESSOR.with(|cell| {
        let mut slot = cell.borrow_mut();
        let decompressor = match slot.as_mut() {
            Some(d) => d,
            None => {
                let d = zstd::bulk::Decompressor::new().map_err(|_| FrameError::Compression)?;
                slot.insert(d)
            }
        };
        decompressor
            .decompress(payload, MUX_MAX_DATA_CHUNK + 1)
            .map_err(|_| FrameError::Compression)
    })?;
    if decoded.len() > MUX_MAX_DATA_CHUNK {
        return Err(FrameError::TooLarge);
    }
    Ok(decoded)
}

/// Lightweight per-stream adaptive compressor state.
///
/// Reuses thread-local zstd contexts (zero per-stream memory overhead) and backs off
/// when consecutive large chunks fail to shrink by >= 10% (e.g. PNG/JPEG/MP4/gzip streams),
/// periodically re-probing in case a keep-alive HTTP connection switches back to text/JSON/JS.
#[derive(Debug, Clone, Copy)]
pub struct AdaptiveCompressor {
    enabled: bool,
    incompressible_streak: u8,
    skip_remaining: u8,
}

impl AdaptiveCompressor {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            incompressible_streak: 0,
            skip_remaining: 0,
        }
    }

    pub fn encode_data(&mut self, stream_id: u32, data: &[u8]) -> Result<Vec<u8>, FrameError> {
        if stream_id == 0 {
            return Err(FrameError::Header);
        }
        if data.len() > MUX_MAX_DATA_CHUNK {
            return Err(FrameError::TooLarge);
        }
        let mut frame = Vec::with_capacity(MUX_HEADER_LEN + data.len());
        write_header(&mut frame, MuxKind::Data, 0, stream_id);

        let try_compress = self.enabled && data.len() >= COMPRESS_MIN_LEN && {
            if self.skip_remaining > 0 {
                self.skip_remaining -= 1;
                false
            } else {
                true
            }
        };

        if try_compress {
            let max_compressed = (data.len() * 9) / 10;
            if max_compressed > 0 && MUX_HEADER_LEN + max_compressed <= MUX_MAX_WS_MESSAGE {
                frame.resize(MUX_HEADER_LEN + max_compressed, 0);
                if let Some(written) = compress_into(data, &mut frame[MUX_HEADER_LEN..])? {
                    frame[2] = FLAG_COMPRESSED;
                    frame.truncate(MUX_HEADER_LEN + written);
                    self.incompressible_streak = 0;
                    return Ok(frame);
                }
                frame.truncate(MUX_HEADER_LEN);
                if data.len() >= PROBE_INCOMPRESSIBLE_MIN_LEN {
                    self.incompressible_streak = self.incompressible_streak.saturating_add(1);
                    if self.incompressible_streak >= 2 {
                        let shift = (self.incompressible_streak - 2).min(3);
                        self.skip_remaining = 4u8 << shift; // 4, 8, 16, 32 chunks
                    }
                }
            }
        }

        frame.extend_from_slice(data);
        if frame.len() > MUX_MAX_WS_MESSAGE {
            return Err(FrameError::TooLarge);
        }
        Ok(frame)
    }
}

#[inline]
fn write_header(buf: &mut Vec<u8>, kind: MuxKind, flags: u8, stream_id: u32) {
    buf.push(MUX_VERSION);
    buf.push(kind as u8);
    buf.push(flags);
    buf.extend_from_slice(&stream_id.to_be_bytes());
}

pub fn encode_open(stream_id: u32, port: u16) -> Vec<u8> {
    let mut frame = Vec::with_capacity(MUX_HEADER_LEN + 2);
    write_header(&mut frame, MuxKind::Open, 0, stream_id);
    frame.extend_from_slice(&port.to_be_bytes());
    frame
}

pub fn encode_fin(stream_id: u32) -> Vec<u8> {
    let mut frame = Vec::with_capacity(MUX_HEADER_LEN);
    write_header(&mut frame, MuxKind::Fin, 0, stream_id);
    frame
}

pub fn encode_rst(stream_id: u32, code: u8) -> Vec<u8> {
    let mut frame = Vec::with_capacity(MUX_HEADER_LEN + 1);
    write_header(&mut frame, MuxKind::Rst, 0, stream_id);
    frame.push(code);
    frame
}

pub fn encode_window_update(stream_id: u32, increment: u32) -> Vec<u8> {
    let mut frame = Vec::with_capacity(MUX_HEADER_LEN + 4);
    write_header(&mut frame, MuxKind::WindowUpdate, 0, stream_id);
    frame.extend_from_slice(&increment.to_be_bytes());
    frame
}

pub fn encode_lane_ready() -> Vec<u8> {
    let mut frame = Vec::with_capacity(MUX_HEADER_LEN);
    write_header(&mut frame, MuxKind::LaneReady, 0, 0);
    frame
}

/// Validates and inspects the 7-byte mux header in O(1) without allocating or decompressing.
pub fn decode_header(frame: &[u8], compression: bool) -> Result<(MuxHeader, &[u8]), FrameError> {
    if frame.len() < MUX_HEADER_LEN || frame[0] != MUX_VERSION {
        return Err(FrameError::Header);
    }
    if frame.len() > MUX_MAX_WS_MESSAGE {
        return Err(FrameError::TooLarge);
    }
    let kind = MuxKind::from_byte(frame[1])?;
    let flags = frame[2];
    if flags & !FLAG_COMPRESSED != 0 {
        return Err(FrameError::Type);
    }
    let stream_id = u32::from_be_bytes([frame[3], frame[4], frame[5], frame[6]]);
    let payload = &frame[MUX_HEADER_LEN..];

    match kind {
        MuxKind::Data => {
            if stream_id == 0 {
                return Err(FrameError::Header);
            }
            if (flags & FLAG_COMPRESSED) != 0 {
                if !compression {
                    return Err(FrameError::CompressionNotNegotiated);
                }
            } else if payload.len() > MUX_MAX_DATA_CHUNK {
                return Err(FrameError::TooLarge);
            }
        }
        MuxKind::Open => {
            if flags != 0 || stream_id == 0 || payload.len() != 2 {
                return Err(FrameError::Type);
            }
        }
        MuxKind::Fin => {
            if flags != 0 || stream_id == 0 || !payload.is_empty() {
                return Err(FrameError::Type);
            }
        }
        MuxKind::Rst => {
            if flags != 0 || stream_id == 0 || payload.len() != 1 {
                return Err(FrameError::Type);
            }
        }
        MuxKind::WindowUpdate => {
            if flags != 0 || stream_id == 0 || payload.len() != 4 {
                return Err(FrameError::Type);
            }
        }
        MuxKind::LaneReady => {
            if flags != 0 || stream_id != 0 || !payload.is_empty() {
                return Err(FrameError::Type);
            }
        }
    }

    Ok((
        MuxHeader {
            kind,
            flags,
            stream_id,
        },
        payload,
    ))
}

#[inline]
pub fn decode_open_port(payload: &[u8]) -> Result<u16, FrameError> {
    if payload.len() != 2 {
        return Err(FrameError::Type);
    }
    Ok(u16::from_be_bytes([payload[0], payload[1]]))
}

#[inline]
pub fn decode_rst_code(payload: &[u8]) -> Result<u8, FrameError> {
    if payload.len() != 1 {
        return Err(FrameError::Type);
    }
    Ok(payload[0])
}

/// The peer can return consumed credit and grow its target window, but
/// outstanding send credit must never exceed the negotiated mux maximum.
pub fn grant_credit(window: &std::sync::atomic::AtomicUsize, increment: u32) -> bool {
    use std::sync::atomic::Ordering;
    increment != 0 && window.fetch_update(Ordering::AcqRel, Ordering::Acquire, |available| {
        available.checked_add(increment as usize).filter(|&n| n <= MUX_MAX_WINDOW as usize)
    }).is_ok()
}

#[inline]
pub fn decode_window_increment(payload: &[u8]) -> Result<u32, FrameError> {
    if payload.len() != 4 {
        return Err(FrameError::Type);
    }
    Ok(u32::from_be_bytes([
        payload[0], payload[1], payload[2], payload[3],
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flow_credit_rejects_overgrant_without_mutating_the_window() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let window = AtomicUsize::new(MUX_INITIAL_WINDOW as usize);
        assert!(!grant_credit(&window, 0));
        assert!(!grant_credit(&window, u32::MAX));
        assert!(grant_credit(&window, MUX_MAX_WINDOW - MUX_INITIAL_WINDOW));
        assert!(!grant_credit(&window, 1));
        assert_eq!(window.load(Ordering::Relaxed), MUX_MAX_WINDOW as usize);
    }

    #[test]
    fn mux_control_frames_roundtrip() {
        let open = encode_open(42, 8888);
        let (h, p) = decode_header(&open, true).unwrap();
        assert_eq!(h.kind, MuxKind::Open);
        assert_eq!(h.stream_id, 42);
        assert_eq!(decode_open_port(p).unwrap(), 8888);

        let fin = encode_fin(42);
        let (h, p) = decode_header(&fin, true).unwrap();
        assert_eq!(h.kind, MuxKind::Fin);
        assert_eq!(h.stream_id, 42);
        assert!(p.is_empty());

        let rst = encode_rst(42, RST_PORT_NOT_TRUSTED);
        let (h, p) = decode_header(&rst, true).unwrap();
        assert_eq!(h.kind, MuxKind::Rst);
        assert_eq!(decode_rst_code(p).unwrap(), RST_PORT_NOT_TRUSTED);

        let win = encode_window_update(42, 512 * 1024);
        let (h, p) = decode_header(&win, true).unwrap();
        assert_eq!(h.kind, MuxKind::WindowUpdate);
        assert_eq!(decode_window_increment(p).unwrap(), 512 * 1024);

        let ready = encode_lane_ready();
        let (h, p) = decode_header(&ready, false).unwrap();
        assert_eq!(h.kind, MuxKind::LaneReady);
        assert_eq!(h.stream_id, 0);
        assert!(p.is_empty());
    }

    #[test]
    fn mux_data_roundtrips_and_compresses_compressible_payloads() {
        let mut comp = AdaptiveCompressor::new(true);
        for payload in [
            vec![],
            b"GET / HTTP/1.1\r\n\r\n".to_vec(),
            vec![b'a'; 1024],
            vec![b'x'; MUX_MAX_DATA_CHUNK],
        ] {
            let encoded = comp.encode_data(7, &payload).unwrap();
            let (h, body) = decode_header(&encoded, true).unwrap();
            assert_eq!(h.kind, MuxKind::Data);
            assert_eq!(h.stream_id, 7);
            let decoded = if h.is_compressed() {
                assert!(payload.len() >= COMPRESS_MIN_LEN);
                assert!(encoded.len() < payload.len());
                decompress_data(body).unwrap()
            } else {
                body.to_vec()
            };
            assert_eq!(decoded, payload);
        }
    }

    #[test]
    fn adaptive_compressor_skips_incompressible_streams_and_reprobes() {
        let mut comp = AdaptiveCompressor::new(true);
        // Pseudo-random incompressible 8 KiB block
        let mut rng: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut random = vec![0u8; 8192];
        for b in &mut random {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            *b = (rng & 0xff) as u8;
        }
        // Two consecutive incompressible chunks trigger skip backoff (4 chunks)
        for _ in 0..2 {
            let f = comp.encode_data(1, &random).unwrap();
            let (h, _) = decode_header(&f, true).unwrap();
            assert!(!h.is_compressed());
        }
        assert_eq!(comp.skip_remaining, 4);
        // Next 4 chunks skip compression even if compressible, then 5th re-probes and compresses!
        let text = vec![b'A'; 8192];
        for _ in 0..4 {
            let f = comp.encode_data(1, &text).unwrap();
            let (h, _) = decode_header(&f, true).unwrap();
            assert!(!h.is_compressed());
        }
        let probed = comp.encode_data(1, &text).unwrap();
        let (h, body) = decode_header(&probed, true).unwrap();
        assert!(h.is_compressed());
        assert_eq!(decompress_data(body).unwrap(), text);
        assert_eq!(comp.incompressible_streak, 0);
    }

    #[test]
    fn mux_rejects_unnegotiated_compression_bombs_and_invalid_frames() {
        let mut comp = AdaptiveCompressor::new(true);
        let compressed = comp.encode_data(3, &vec![b'z'; MUX_MAX_DATA_CHUNK]).unwrap();
        assert_eq!(
            decode_header(&compressed, false),
            Err(FrameError::CompressionNotNegotiated)
        );

        let bomb = zstd::bulk::compress(&vec![b'z'; MUX_MAX_DATA_CHUNK + 1], 1).unwrap();
        assert!(decompress_data(&bomb).is_err());

        for bad in [
            vec![],
            vec![1, 0, 0, 0, 0, 0, 1],       // wrong version
            vec![2, 9, 0, 0, 0, 0, 1],       // invalid kind
            vec![2, 0, 2, 0, 0, 0, 1],       // invalid flags
            vec![2, 0, 0, 0, 0, 0, 0],       // Data with stream_id 0
            vec![2, 1, 0, 0, 0, 0, 1, 0],    // truncated Open port
            vec![2, 5, 0, 0, 0, 0, 1],       // LaneReady with nonzero stream_id
            vec![2, 2, 0, 0, 0, 0, 1, 0xff], // Fin with payload
            vec![2, 3, 0, 0, 0, 0, 1],       // Rst missing code
            vec![2, 4, 0, 0, 0, 0, 1, 0, 1], // truncated WindowUpdate
        ] {
            assert!(decode_header(&bad, true).is_err(), "expected err for {bad:?}");
        }
        assert!(comp.encode_data(1, &vec![0u8; MUX_MAX_DATA_CHUNK + 1]).is_err());
    }
}
