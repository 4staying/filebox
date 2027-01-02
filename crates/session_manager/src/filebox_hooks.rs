// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox provider scan hooks.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Thread-local cooperative hooks invoked from upstream ScanStatus / FileParseCache loops.
//! Upstream parsers keep their exact signatures; the Filebox scheduler installs a context on
//! each background worker thread to provide pause/cancel/skip, load-aware yielding, persistent
//! fingerprint cache hits across restarts, and progressive metadata batches.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use filebox_protocol::session_manager::SessionMeta;

use crate::catalog::FingerprintMap;
use crate::governor::ResourceGovernor;
use crate::scheduler::{ProviderRun, WorkerEvent};

pub const METADATA_FLUSH_BATCH: usize = 32;

pub struct HookContext {
    pub run: Arc<ProviderRun>,
    pub governor: Arc<ResourceGovernor>,
    pub paused: Arc<AtomicBool>,
    pub fingerprints: Arc<FingerprintMap>,
    pub tx: SyncSender<WorkerEvent>,
    pub buffer: Vec<(SessionMeta, u64, Option<i64>)>,
    /// Last streamed signature per session so final post-processed metas only re-send diffs.
    pub emitted_sigs: std::collections::HashMap<(String, String, String), (Option<String>, Option<String>, Option<i64>, Option<String>)>,
    pub window_start: Instant,
    pub busy_ms: f64,
}

thread_local! {
    static HOOK_CTX: RefCell<Option<HookContext>> = const { RefCell::new(None) };
}

pub struct HookGuard;

pub fn install(ctx: HookContext) -> HookGuard {
    HOOK_CTX.with(|slot| *slot.borrow_mut() = Some(ctx));
    HookGuard
}

impl Drop for HookGuard {
    fn drop(&mut self) {
        flush_buffer();
        HOOK_CTX.with(|slot| *slot.borrow_mut() = None);
    }
}

pub fn current_run() -> Option<Arc<ProviderRun>> {
    HOOK_CTX.with(|slot| slot.borrow().as_ref().map(|c| c.run.clone()))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn run_aborted(run: &ProviderRun) -> bool {
    run.cancelled.load(Ordering::Relaxed)
        || run.skipped.load(Ordering::Relaxed)
        || run.quarantined.load(Ordering::Relaxed)
}

fn note_progress(run: &ProviderRun) {
    run.last_progress_ms.store(now_ms(), Ordering::Relaxed);
    *run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
}

/// Cooperative gate before directory listing / stat. Returns false to abort early.
/// Aborting walks must mark `status.incomplete = true` (handled by callers) so partial
/// walks never authorize pruning cached sessions.
pub fn before_fs_op(is_dir_listing: bool) -> bool {
    HOOK_CTX.with(|slot| {
        let mut borrowed = slot.borrow_mut();
        let Some(ctx) = borrowed.as_mut() else { return true; };
        while ctx.paused.load(Ordering::Relaxed) && !run_aborted(&ctx.run) {
            *ctx.run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
            std::thread::sleep(Duration::from_millis(100));
        }
        if run_aborted(&ctx.run) {
            ctx.run.incomplete.store(true, Ordering::Relaxed);
            return false;
        }
        if is_dir_listing {
            let decision = ctx.governor.evaluate();
            if decision.reconnecting || decision.scan_delay >= Duration::from_millis(40) {
                let delay = (decision.scan_delay / 4).min(Duration::from_millis(15));
                std::thread::sleep(delay);
            }
            *ctx.run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        }
        true
    })
}

pub fn on_dir_listed() {
    HOOK_CTX.with(|slot| {
        if let Some(ctx) = slot.borrow().as_ref() {
            note_progress(&ctx.run);
        }
    });
}

/// Sort candidate files newest-first by path name (date directories and timestamped rollout
/// names order naturally descending) with zero extra stat syscalls, and report exact candidate total.
pub fn prioritize_files(files: &mut [PathBuf]) {
    files.sort_by(|a, b| b.cmp(a));
    HOOK_CTX.with(|slot| {
        let borrowed = slot.borrow();
        if let Some(ctx) = borrowed.as_ref() {
            ctx.run.streamed.store(true, Ordering::Relaxed);
            ctx.run.total_files.fetch_add(files.len(), Ordering::Relaxed);
            ctx.run.has_exact_total.store(true, Ordering::Relaxed);
            ctx.run.discovered.fetch_add(files.len(), Ordering::Relaxed);
            note_progress(&ctx.run);
        }
    });
}

/// Called once per candidate file in FileParseCache. Returns false to break the loop early.
pub fn before_file(_path: &Path) -> bool {
    HOOK_CTX.with(|slot| {
        let mut borrowed = slot.borrow_mut();
        let Some(ctx) = borrowed.as_mut() else { return true; };
        while ctx.paused.load(Ordering::Relaxed) && !run_aborted(&ctx.run) {
            *ctx.run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
            std::thread::sleep(Duration::from_millis(100));
        }
        if run_aborted(&ctx.run) {
            ctx.run.incomplete.store(true, Ordering::Relaxed);
            return false;
        }
        let mut decision = ctx.governor.evaluate();
        while decision.reconnecting && !run_aborted(&ctx.run) && !ctx.paused.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(200));
            *ctx.run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
            decision = ctx.governor.evaluate();
        }
        if run_aborted(&ctx.run) {
            ctx.run.incomplete.store(true, Ordering::Relaxed);
            return false;
        }
        if decision.scan_delay > Duration::ZERO {
            std::thread::sleep(decision.scan_delay);
            *ctx.run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        }
        true
    })
}

pub fn fingerprint_for(path: &Path, len: u64, mtime: Option<i64>) -> Option<crate::session_manager::SessionMeta> {
    HOOK_CTX.with(|slot| {
        let borrowed = slot.borrow();
        let ctx = borrowed.as_ref()?;
        if ctx.fingerprints.is_empty() { return None; }
        let key = (ctx.run.provider_id.clone(), path.to_string_lossy().to_string());
        let (size, mtime_ns, meta) = ctx.fingerprints.get(&key)?;
        if size == &len && mtime_ns == &mtime {
            Some(meta.clone())
        } else {
            None
        }
    })
}

pub fn mtime_ns(modified: Option<SystemTime>) -> Option<i64> {
    modified.map(|t| match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_nanos().min(i64::MAX as u128) as i64,
        Err(e) => -(e.duration().as_nanos().min(i64::MAX as u128) as i64),
    })
}

/// Record one finished candidate file (parsed, cache hit, or failed parse) and emit progressive metadata.
pub fn after_file(meta: Option<&crate::session_manager::SessionMeta>, unchanged: bool, len: u64, mtime: Option<i64>, failed: bool, parse_ms: f64) {
    HOOK_CTX.with(|slot| {
        let mut borrowed = slot.borrow_mut();
        let Some(ctx) = borrowed.as_mut() else { return; };
        if failed {
            ctx.run.failed_files.fetch_add(1, Ordering::Relaxed);
        }
        ctx.run.processed_files.fetch_add(1, Ordering::Relaxed);
        if unchanged {
            ctx.run.unchanged_files.fetch_add(1, Ordering::Relaxed);
        }
        note_progress(&ctx.run);
        ctx.governor.observe_io_latency(Duration::from_secs_f64((parse_ms / 1000.0).max(0.0)));
        if let Some(m) = meta {
            ctx.run.valid_metas_count.fetch_add(1, Ordering::Relaxed);
            let item = to_proto_meta(m);
            ctx.emitted_sigs.insert(
                (item.provider_id.clone(), item.session_id.clone(), item.source_path.clone().unwrap_or_default()),
                (item.title.clone(), item.summary.clone(), item.last_active_at, item.resume_command.clone()),
            );
            ctx.buffer.push((item, len, mtime));
            if ctx.buffer.len() >= METADATA_FLUSH_BATCH {
                flush_buffer_locked(ctx);
            }
        }
        // Target ~15-20% of one logical core for background metadata parsing.
        ctx.busy_ms += parse_ms.max(0.1);
        let window_ms = ctx.window_start.elapsed().as_secs_f64() * 1000.0;
        if window_ms >= 500.0 {
            let duty = ctx.busy_ms / window_ms.max(1.0);
            if duty > 0.20 {
                let sleep_ms = ((duty / 0.15 - 1.0) * window_ms).min(200.0);
                if sleep_ms > 2.0 {
                    std::thread::sleep(Duration::from_millis(sleep_ms as u64));
                    *ctx.run.last_progress_instant.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
                }
            }
            ctx.window_start = Instant::now();
            ctx.busy_ms = 0.0;
        }
    });
}

pub fn flush_buffer() {
    HOOK_CTX.with(|slot| {
        let mut borrowed = slot.borrow_mut();
        if let Some(ctx) = borrowed.as_mut() {
            flush_buffer_locked(ctx);
        }
    });
}

fn send_event(ctx: &HookContext, mut event: WorkerEvent) {
    loop {
        match ctx.tx.try_send(event) {
            Ok(()) => return,
            Err(std::sync::mpsc::TrySendError::Disconnected(_)) => return,
            Err(std::sync::mpsc::TrySendError::Full(back)) => {
                event = back;
                if run_aborted(&ctx.run) { return; }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

fn flush_buffer_locked(ctx: &mut HookContext) {
    if ctx.buffer.is_empty() { return; }
    let items = std::mem::take(&mut ctx.buffer);
    send_event(ctx, WorkerEvent::Sessions { generation: ctx.run.generation, provider_id: ctx.run.provider_id.clone(), items });
}

/// Finalize non-streamed provider results and set exact totals for providers without FileParseCache.
pub fn complete_run_metas(metas: &[crate::session_manager::SessionMeta]) {
    HOOK_CTX.with(|slot| {
        let mut borrowed = slot.borrow_mut();
        let Some(ctx) = borrowed.as_mut() else { return; };
        let streamed = ctx.run.streamed.load(Ordering::Relaxed);
        if !streamed {
            let count = metas.len();
            ctx.run.processed_files.store(count, Ordering::Relaxed);
            ctx.run.total_files.store(count, Ordering::Relaxed);
            ctx.run.has_exact_total.store(true, Ordering::Relaxed);
            ctx.run.discovered.fetch_max(count, Ordering::Relaxed);
            ctx.run.valid_metas_count.store(count, Ordering::Relaxed);
        }
        // Emit final results in bounded chunks (256 rows per transaction on the coordinator):
        // - non-streamed providers batch-commit their complete result set;
        // - streamed providers may apply post-processing after FileParseCache (e.g. Codex external
        //   thread titles) that per-file hooks could not see. Zero size/None mtime preserves
        //   existing fingerprint columns in SQLite via upsert CASE guards.
        if streamed && run_aborted(&ctx.run) {
            note_progress(&ctx.run);
            return;
        }
        if streamed {
            // Only post-processed diffs (e.g. Codex external thread titles applied after FileParseCache);
            // unchanged per-file items were already streamed with real size/mtime fingerprints.
            let diffs: Vec<(SessionMeta, u64, Option<i64>)> = metas.iter().map(to_proto_meta).filter_map(|item| {
                let key = (item.provider_id.clone(), item.session_id.clone(), item.source_path.clone().unwrap_or_default());
                let sig = (item.title.clone(), item.summary.clone(), item.last_active_at, item.resume_command.clone());
                if ctx.emitted_sigs.get(&key).map(|prev| *prev == sig).unwrap_or(false) {
                    None
                } else {
                    ctx.emitted_sigs.insert(key, sig);
                    Some((item, 0, None))
                }
            }).collect();
            for chunk in diffs.chunks(256) {
                send_event(ctx, WorkerEvent::Sessions { generation: ctx.run.generation, provider_id: ctx.run.provider_id.clone(), items: chunk.to_vec() });
            }
        } else {
            for chunk in metas.chunks(256) {
                let items: Vec<(SessionMeta, u64, Option<i64>)> = chunk.iter().map(|m| (to_proto_meta(m), 0, None)).collect();
                send_event(ctx, WorkerEvent::Sessions { generation: ctx.run.generation, provider_id: ctx.run.provider_id.clone(), items });
            }
        }
        note_progress(&ctx.run);
    });
}

pub fn from_proto_meta(m: &SessionMeta) -> crate::session_manager::SessionMeta {
    crate::session_manager::SessionMeta {
        provider_id: m.provider_id.clone(),
        session_id: m.session_id.clone(),
        title: m.title.clone(),
        summary: m.summary.clone(),
        project_dir: m.project_dir.clone(),
        created_at: m.created_at,
        last_active_at: m.last_active_at,
        source_path: m.source_path.clone(),
        resume_command: m.resume_command.clone(),
    }
}

pub fn to_proto_meta(m: &crate::session_manager::SessionMeta) -> SessionMeta {
    SessionMeta {
        provider_id: m.provider_id.clone(),
        session_id: m.session_id.clone(),
        title: m.title.clone(),
        summary: m.summary.clone(),
        project_dir: m.project_dir.clone(),
        created_at: m.created_at,
        last_active_at: m.last_active_at,
        source_path: m.source_path.clone(),
        resume_command: m.resume_command.clone(),
    }
}
// </FILEBOX_SPECIFIC_CODE>
