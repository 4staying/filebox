// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox session metadata catalog.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Persistent session metadata cache (`session-catalog.db`) plus a bounded in-memory mirror.
//! Stores titles, paths and timestamps only (never transcripts, images or tool outputs).
//! Degrades to a bounded in-memory cache when SQLite is unavailable, corrupted or read-only.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, RwLock, TryLockError};
use std::time::Instant;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use filebox_protocol::session_manager::SessionMeta;

use crate::fs_probe;
use crate::sync_utils::MutexExt;

pub type FingerprintMap = HashMap<(String, String), (u64, Option<i64>, crate::session_manager::SessionMeta)>;

/// Parser format generation (tracks upstream version). Bump when cached metadata semantics change.
/// 40068: summary now stores the first user message instead of the last message.
pub const PARSE_VERSION: i64 = 40068;
const CATALOG_SCHEMA_VERSION: i64 = 1;
pub const DEFAULT_MIRROR_BUDGET_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct CatalogRecord {
    pub meta: SessionMeta,
    pub source_size: u64,
    pub source_mtime_ns: Option<i64>,
    pub index_state: String,
    pub error_state: Option<String>,
}

#[derive(Debug, Clone)]
pub struct FingerprintEntry {
    pub size: u64,
    pub mtime_ns: Option<i64>,
}

type PrimaryKey = (String, String, String);
type SortKey = (std::cmp::Reverse<i64>, String, String, String);

fn sort_key(meta: &SessionMeta) -> SortKey {
    let ts = meta.last_active_at.or(meta.created_at).unwrap_or(0);
    (
        std::cmp::Reverse(ts),
        meta.provider_id.clone(),
        meta.session_id.clone(),
        meta.source_path.clone().unwrap_or_default(),
    )
}

const SQL_PAGE_ORDER: &str = "ORDER BY COALESCE(last_active_at, created_at, 0) DESC, provider_id ASC, session_id ASC, source_path ASC";

fn primary_key(meta: &SessionMeta) -> PrimaryKey {
    (
        meta.provider_id.clone(),
        meta.session_id.clone(),
        meta.source_path.clone().unwrap_or_default(),
    )
}

fn row_overhead(meta: &SessionMeta) -> usize {
    160 + meta.title.as_deref().map(str::len).unwrap_or(0)
        + meta.summary.as_deref().map(str::len).unwrap_or(0)
        + meta.project_dir.as_deref().map(str::len).unwrap_or(0)
        + meta.source_path.as_deref().map(str::len).unwrap_or(0)
        + meta.resume_command.as_deref().map(str::len).unwrap_or(0)
        + meta.provider_id.len() + meta.session_id.len()
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[derive(Default)]
struct Mirror {
    by_id: HashMap<PrimaryKey, SessionMeta>,
    ordered: BTreeMap<SortKey, PrimaryKey>,
    gens: HashMap<PrimaryKey, u64>,
    approx_bytes: usize,
    complete: bool,
}

impl Mirror {
    fn insert(&mut self, meta: SessionMeta, generation: u64, budget: usize) {
        let pk = primary_key(&meta);
        let bytes = row_overhead(&meta);
        let Some(old_bytes) = self.by_id.get(&pk).map(row_overhead) else {
            if !self.complete {
                // Already over budget once: never grow the mirror beyond the bounded subset.
                return;
            }
            if self.approx_bytes.saturating_add(bytes) > budget {
                // Budget exhausted: mirror holds a bounded subset; SQL fallback serves exact pages.
                self.complete = false;
                return;
            }
            self.approx_bytes = self.approx_bytes.saturating_add(bytes);
            self.ordered.insert(sort_key(&meta), pk.clone());
            self.gens.insert(pk.clone(), generation);
            self.by_id.insert(pk, meta);
            return;
        };
        if self.approx_bytes.saturating_sub(old_bytes).saturating_add(bytes) > budget {
            self.complete = false;
            return;
        }
        if let Some(old) = self.by_id.remove(&pk) {
            self.ordered.remove(&sort_key(&old));
            self.gens.remove(&pk);
            self.approx_bytes = self.approx_bytes.saturating_sub(row_overhead(&old));
        }
        self.approx_bytes = self.approx_bytes.saturating_add(bytes);
        self.ordered.insert(sort_key(&meta), pk.clone());
        self.gens.insert(pk.clone(), generation);
        self.by_id.insert(pk, meta);
    }

    /// Remove stale mirror rows of a provider not refreshed at `generation`. Pure memory, O(N),
    /// never touches SQLite; works identically for SQLite and memory-only caches.
    fn remove_provider_older_than(&mut self, provider_id: &str, generation: u64) -> usize {
        let doomed: Vec<PrimaryKey> = self.gens.iter()
            .filter(|(pk, gen)| pk.0 == provider_id && **gen < generation)
            .map(|(k, _)| k.clone())
            .collect();
        let mut removed = 0;
        for pk in doomed {
            if let Some(old) = self.by_id.remove(&pk) {
                self.ordered.remove(&sort_key(&old));
                self.approx_bytes = self.approx_bytes.saturating_sub(row_overhead(&old));
                removed += 1;
            }
            self.gens.remove(&pk);
        }
        removed
    }

    fn page_memory(&self, offset: usize, limit: usize, provider_ids: Option<&[String]>) -> (Vec<SessionMeta>, usize) {
        let limit = limit.clamp(1, filebox_protocol::session_manager::MAX_PAGE_LIMIT);
        if provider_ids.map_or(true, |ids| ids.is_empty()) {
            let total = self.by_id.len();
            let sessions = self.ordered.values().skip(offset).take(limit)
                .filter_map(|k| self.by_id.get(k).cloned()).collect();
            return (sessions, total);
        }
        let ids = provider_ids.unwrap();
        let mut total = 0usize;
        let mut sessions = Vec::new();
        for pk in self.ordered.values() {
            let Some(m) = self.by_id.get(pk) else { continue; };
            if !ids.iter().any(|id| id == &m.provider_id) { continue; }
            if total >= offset && sessions.len() < limit {
                sessions.push(m.clone());
            }
            total += 1;
        }
        (sessions, total)
    }

    fn clear(&mut self) {
        *self = Self { by_id: HashMap::new(), ordered: BTreeMap::new(), gens: HashMap::new(), approx_bytes: 0, complete: true };
    }
}

pub struct CatalogStore {
    db_path: PathBuf,
    mirror_budget: usize,
    /// In-memory mirror has its own RwLock so status/page readers never wait on SQLite transactions.
    /// Lock ordering rule: never acquire `inner` while holding `mirror` (always `inner` then `mirror`).
    mirror: RwLock<Mirror>,
    inner: Mutex<CatalogInner>,
    row_count: AtomicUsize,
    catalog_bytes: AtomicU64,
    last_updated_ms: AtomicI64,
    memory_only_flag: AtomicBool,
    mirror_ready: AtomicBool,
    storage_warning: RwLock<Option<String>>,
}

struct CatalogInner {
    conn: Option<Connection>,
    memory_only: bool,
    mirror_loaded: bool,
    complete_providers: Vec<String>,
    last_open_attempt: Option<Instant>,
}

impl CatalogStore {
    pub fn new(db_path: PathBuf, mirror_budget: usize) -> Self {
        Self {
            db_path,
            mirror_budget,
            mirror: RwLock::new(Mirror { complete: true, ..Default::default() }),
            inner: Mutex::new(CatalogInner {
                conn: None,
                memory_only: false,
                mirror_loaded: false,
                complete_providers: Vec::new(),
                last_open_attempt: None,
            }),
            row_count: AtomicUsize::new(0),
            catalog_bytes: AtomicU64::new(0),
            last_updated_ms: AtomicI64::new(0),
            memory_only_flag: AtomicBool::new(false),
            mirror_ready: AtomicBool::new(false),
            storage_warning: RwLock::new(None),
        }
    }

    pub fn db_path(&self) -> &Path { &self.db_path }

    pub fn is_persistent(&self) -> bool {
        !self.memory_only_flag.load(Ordering::Relaxed)
    }

    

    fn ensure_connection(&self, inner: &mut CatalogInner) -> Result<(), String> {
        if inner.conn.is_some() {
            return Ok(());
        }
        // Retry transient open failures (BUSY / I/O / disk full) after a short cooldown, never on hot loop.
        if inner.last_open_attempt.map(|t| t.elapsed() < std::time::Duration::from_secs(2)).unwrap_or(false) {
            return Ok(());
        }
        inner.last_open_attempt = Some(Instant::now());
        match Self::open_conn_for(&self.db_path) {
            Ok(conn) => {
                self.mark_conn_ok(inner);
                inner.conn = Some(conn);
                Ok(())
            }
            Err(first) if is_corruption_err(&first) => {
                // Only confirmed corruption quarantines cache files; BUSY/IO errors never unlink WAL/SHM.
                inner.conn = None;
                quarantine_db_files(&self.db_path);
                match Self::open_conn_for(&self.db_path) {
                    Ok(conn) => {
                        self.mark_conn_ok(inner);
                        self.set_warning(Some("Metadata cache file was corrupted and has been rebuilt.".into()));
                        inner.conn = Some(conn);
                        Ok(())
                    }
                    Err(second) => {
                        self.set_memory_only(inner, true, Some(format!(
                            "Metadata cache unavailable ({second}); using bounded in-memory cache (first error: {first})"
                        )));
                        Ok(())
                    }
                }
            }
            Err(first) => {
                // Keep last-good DB files intact and retry opening after cooldown.
                self.set_memory_only(inner, true, Some(format!(
                    "Metadata cache temporarily unavailable ({first}); retrying in background (serving memory mirror)"
                )));
                Ok(())
            }
        }
    }

    fn set_memory_only(&self, inner: &mut CatalogInner, on: bool, warning: Option<String>) {
        inner.memory_only = on;
        self.memory_only_flag.store(on, Ordering::Relaxed);
        *self.storage_warning.write().unwrap_or_else(|e| e.into_inner()) = warning;
    }

    fn set_warning(&self, warning: Option<String>) {
        *self.storage_warning.write().unwrap_or_else(|e| e.into_inner()) = warning;
    }

    fn mark_conn_ok(&self, inner: &mut CatalogInner) {
        inner.memory_only = false;
        self.memory_only_flag.store(false, Ordering::Relaxed);
        self.catalog_bytes.store(db_file_size(&self.db_path), Ordering::Relaxed);
    }

    fn open_conn_for(db_path: &Path) -> rusqlite::Result<Connection> {
        if let Some(parent) = db_path.parent() {
            let _ = fs_probe::create_private_dir(parent);
        }
        let conn = Connection::open(db_path)?;
        fs_probe::set_private_permissions(db_path, 0o600);
        conn.busy_timeout(std::time::Duration::from_millis(2000))?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "journal_mode", fs_probe::sqlite_journal_mode(db_path))?;
        init_schema(&conn)?;
        fs_probe::set_private_permissions(db_path, 0o600);
        Ok(conn)
    }

    /// Load persisted catalog into the in-memory mirror (idempotent). Returns last scan timestamp.
    pub fn load_once(&self) -> Result<Option<i64>, String> {
        let mut inner = self.inner.lock_recover();
        if inner.mirror_loaded {
            return Ok(self.last_updated_at());
        }
        self.ensure_connection(&mut inner)?;
        let mut mirror = self.mirror.write().unwrap_or_else(|e| e.into_inner());
        let query_result: Result<(Vec<SessionMeta>, Option<StoredMeta>, usize), String> = (|| {
            let conn = inner.conn.as_ref().ok_or_else(|| "no connection".to_string())?;
            let mut stmt = conn.prepare(
                "SELECT provider_id, session_id, title, summary, project_dir, created_at, last_active_at,
                        source_path, resume_command
                 FROM catalog_sessions ORDER BY COALESCE(last_active_at, created_at, 0) DESC, provider_id ASC, session_id ASC, source_path ASC",
            ).map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], row_to_meta).map_err(|e| e.to_string())?;
            let metas: Vec<SessionMeta> = rows.filter_map(Result::ok).collect();
            drop(stmt);
            let stored = read_catalog_meta(conn).ok();
            let total: i64 = conn.query_row("SELECT COUNT(*) FROM catalog_sessions", [], |r| r.get(0)).unwrap_or(metas.len() as i64);
            Ok((metas, stored, total.max(0) as usize))
        })();
        inner.mirror_loaded = true;
        match query_result {
            Ok((metas, stored, total)) => {
                mirror.complete = true;
                for meta in metas {
                    // generation 0: any pre-existing row not refreshed by a scan's generation gets pruned then.
                    mirror.insert(meta, 0, self.mirror_budget);
                }
                self.row_count.store(total, Ordering::Relaxed);
                if let Some(meta) = stored {
                    self.last_updated_ms.store(meta.last_updated_at.unwrap_or(0), Ordering::Relaxed);
                    inner.complete_providers = meta.complete_providers;
                }
            }
            Err(e) => {
                self.set_warning(Some(format!("Metadata cache read failed: {e}")));
            }
        }
        drop(mirror);
        self.mirror_ready.store(true, Ordering::Relaxed);
        Ok(self.last_updated_at())
    }

    /// Lookup table used by provider file-parse hooks to skip unchanged files across restarts.
    pub fn load_fingerprints(&self) -> HashMap<(String, String), FingerprintEntry> {
        let mut out = HashMap::new();
        let mut inner = self.inner.lock_recover();
        self.ensure_connection(&mut inner).ok();
        let Some(conn) = inner.conn.as_ref() else { return out; };
        if let Ok(mut stmt) = conn.prepare(
            "SELECT provider_id, source_path, source_size, source_mtime_ns FROM catalog_sessions
             WHERE source_path IS NOT NULL AND parse_version = ?1",
        ) {
            if let Ok(rows) = stmt.query_map(params![PARSE_VERSION], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            }) {
                for row in rows.filter_map(Result::ok) {
                    if row.1.starts_with("sqlite:") || row.1.starts_with("zcode:") { continue; }
                    out.insert((row.0, row.1), FingerprintEntry {
                        size: row.2.max(0) as u64,
                        mtime_ns: row.3,
                    });
                }
            }
        }
        out
    }

    /// Lookup table keyed by `(provider_id, source_path)` with session metadata for FileParseCache hits.
    pub fn fingerprint_map(&self) -> FingerprintMap {
        let mut out = FingerprintMap::new();
        let mut inner = self.inner.lock_recover();
        self.ensure_connection(&mut inner).ok();
        let Some(conn) = inner.conn.as_ref() else { return out; };
        if let Ok(mut stmt) = conn.prepare(
            "SELECT provider_id, session_id, title, summary, project_dir, created_at, last_active_at,
                    source_path, resume_command, source_size, source_mtime_ns
             FROM catalog_sessions WHERE source_path IS NOT NULL AND source_path != '' AND parse_version = ?1",
        ) {
            if let Ok(rows) = stmt.query_map(params![PARSE_VERSION], |row| {
                let source_path: String = row.get(7)?;
                if source_path.starts_with("sqlite:") || source_path.starts_with("zcode:") { return Ok(None); }
                let source_path_for_meta = source_path.clone();
                Ok(Some((
                    row.get::<_, String>(0)?,
                    source_path,
                    row.get::<_, i64>(9)?.max(0) as u64,
                    row.get::<_, Option<i64>>(10)?,
                    crate::session_manager::SessionMeta {
                        provider_id: row.get(0)?,
                        session_id: row.get(1)?,
                        title: row.get(2)?,
                        summary: row.get(3)?,
                        project_dir: row.get(4)?,
                        created_at: row.get(5)?,
                        last_active_at: row.get(6)?,
                        source_path: Some(source_path_for_meta),
                        resume_command: row.get(8)?,
                    },
                )))
            }) {
                for row in rows.filter_map(Result::ok).flatten() {
                    out.insert((row.0, row.1), (row.2, row.3, row.4));
                }
            }
        }
        out
    }

    pub fn upsert_batch(&self, generation: u64, batch: &[CatalogRecord]) -> Result<usize, String> {
        if batch.is_empty() { return Ok(0); }
        let mut inner = self.inner.lock_recover();
        self.ensure_connection(&mut inner)?;
        if inner.conn.is_some() {
            // Bounded transactions even if a caller passes a large batch.
            for chunk in batch.chunks(200) {
                self.upsert_chunk_sql(&mut inner, generation, chunk)?;
            }
            let mut mirror = self.mirror.write().unwrap_or_else(|e| e.into_inner());
            for rec in batch {
                mirror.insert(rec.meta.clone(), generation, self.mirror_budget);
            }
            drop(mirror);
            self.last_updated_ms.store(now_ms(), Ordering::Relaxed);
            self.catalog_bytes.store(db_file_size(&self.db_path), Ordering::Relaxed);
            return Ok(batch.len());
        }
        // Memory-only fallback: bounded mirror keeps serving.
        {
            let mut mirror = self.mirror.write().unwrap_or_else(|e| e.into_inner());
            for rec in batch {
                mirror.insert(rec.meta.clone(), generation, self.mirror_budget);
            }
            if mirror.complete {
                self.row_count.store(mirror.by_id.len(), Ordering::Relaxed);
            }
        }
        inner.memory_only = true;
        self.memory_only_flag.store(true, Ordering::Relaxed);
        self.last_updated_ms.store(now_ms(), Ordering::Relaxed);
        Ok(batch.len())
    }

    fn upsert_chunk_sql(&self, inner: &mut CatalogInner, generation: u64, batch: &[CatalogRecord]) -> Result<(), String> {
        let now = now_ms();
        let write_outcome: rusqlite::Result<(u64, usize)> = (|| {
            let conn = inner.conn.as_ref().unwrap();
            let tx = conn.unchecked_transaction()?;
            {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO catalog_sessions (
                        provider_id, session_id, title, summary, project_dir, created_at, last_active_at,
                        source_path, resume_command, source_size, source_mtime_ns, parse_version,
                        last_verified, scan_generation, index_state, error_state
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
                     ON CONFLICT(provider_id, session_id, source_path) DO UPDATE SET
                        title=excluded.title, summary=excluded.summary, project_dir=excluded.project_dir,
                        created_at=excluded.created_at, last_active_at=excluded.last_active_at,
                        resume_command=excluded.resume_command,
                        source_size=CASE WHEN excluded.source_size = 0 AND excluded.source_mtime_ns IS NULL THEN catalog_sessions.source_size ELSE excluded.source_size END,
                        source_mtime_ns=CASE WHEN excluded.source_size = 0 AND excluded.source_mtime_ns IS NULL THEN catalog_sessions.source_mtime_ns ELSE excluded.source_mtime_ns END,
                        parse_version=excluded.parse_version,
                        last_verified=excluded.last_verified, scan_generation=excluded.scan_generation,
                        index_state=excluded.index_state, error_state=excluded.error_state",
                )?;
                for rec in batch {
                    let m = &rec.meta;
                    let path = m.source_path.as_deref().unwrap_or("");
                    stmt.execute(params![
                        m.provider_id, m.session_id, m.title, m.summary, m.project_dir, m.created_at,
                        m.last_active_at, path, m.resume_command, rec.source_size as i64, rec.source_mtime_ns,
                        PARSE_VERSION, now, generation as i64, rec.index_state, rec.error_state
                    ])?;
                }
            }
            // Checkpoint timestamp advances in the same transaction as the data rows.
            tx.execute(
                "INSERT INTO catalog_meta (key, value) VALUES ('last_updated_at', ?1)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![now.to_string()],
            )?;
            tx.execute(
                "INSERT INTO catalog_meta (key, value) VALUES ('parse_version', ?1)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![PARSE_VERSION.to_string()],
            )?;
            let total: i64 = tx.query_row("SELECT COUNT(*) FROM catalog_sessions", [], |r| r.get(0))?;
            tx.commit()?;
            Ok((page_size_bytes(inner.conn.as_ref().unwrap()), total.max(0) as usize))
        })();
        match write_outcome {
            Ok((bytes, total)) => {
                self.row_count.store(total, Ordering::Relaxed);
                self.catalog_bytes.store(bytes, Ordering::Relaxed);
                self.last_updated_ms.store(now, Ordering::Relaxed);
                inner.memory_only = false;
                self.memory_only_flag.store(false, Ordering::Relaxed);
                self.set_warning(None);
                Ok(())
            }
            Err(e) => {
                if is_disk_full(&e) {
                    inner.memory_only = true;
                    self.memory_only_flag.store(true, Ordering::Relaxed);
                    self.set_warning(Some("Insufficient disk space; serving cached rows in memory while retrying writes.".into()));
                } else if is_corruption_err(&e) {
                    inner.conn = None;
                    quarantine_db_files(&self.db_path);
                    inner.memory_only = true;
                    self.memory_only_flag.store(true, Ordering::Relaxed);
                    self.set_warning(Some("Metadata cache became corrupted and was quarantined; continuing in memory.".into()));
                }
                return Err(e.to_string());
            }
        }
    }

    /// Mark a generation as cleanly verified and record complete providers for safe pruning.
    pub fn finish_generation(&self, complete_providers: &[String]) -> Result<(), String> {
        let mut inner = self.inner.lock_recover();
        inner.complete_providers = complete_providers.to_vec();
        if let Some(conn) = inner.conn.as_ref() {
            let json = serde_json::to_string(complete_providers).unwrap_or_else(|_| "[]".into());
            conn.execute(
                "INSERT INTO catalog_meta (key, value) VALUES ('complete_providers', ?1)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![json],
            ).map_err(|e| e.to_string())?;
        }
        self.last_updated_ms.store(now_ms(), Ordering::Relaxed);
        Ok(())
    }

    /// Remove rows for a provider that were not refreshed during a COMPLETE provider scan.
    /// Never called for partial, cancelled, skipped, or failed provider scans.
    pub fn prune_completed_provider(&self, provider_id: &str, generation: u64) -> Result<usize, String> {
        let inner = self.inner.lock_recover();
        let mut sql_deleted = 0usize;
        if let Some(conn) = inner.conn.as_ref() {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            let changes = tx.execute(
                "DELETE FROM catalog_sessions WHERE provider_id = ?1 AND scan_generation < ?2",
                params![provider_id, generation as i64],
            ).map_err(|e| e.to_string())?;
            let total: i64 = tx.query_row("SELECT COUNT(*) FROM catalog_sessions", [], |r| r.get(0)).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            sql_deleted = changes;
            self.row_count.store(total.max(0) as usize, Ordering::Relaxed);
            self.catalog_bytes.store(db_file_size(&self.db_path), Ordering::Relaxed);
        }
        let mut mirror = self.mirror.write().unwrap_or_else(|e| e.into_inner());
        let mirror_removed = mirror.remove_provider_older_than(provider_id, generation);
        drop(mirror);
        Ok(sql_deleted.max(mirror_removed))
    }

    pub fn page(&self, offset: usize, limit: usize, provider_ids: Option<&[String]>) -> (Vec<SessionMeta>, usize) {
        let limit = limit.clamp(1, filebox_protocol::session_manager::MAX_PAGE_LIMIT);
        if self.mirror_ready.load(Ordering::Relaxed) {
            let mirror = self.mirror.read().unwrap_or_else(|e| e.into_inner());
            if mirror.complete {
                return mirror.page_memory(offset, limit, provider_ids);
            }
        }
        let mut inner = self.inner.lock_recover();
        self.ensure_connection(&mut inner).ok();
        self.page_sql(&inner, offset, limit, provider_ids)
    }

    fn page_sql(&self, inner: &CatalogInner, offset: usize, limit: usize, provider_ids: Option<&[String]>) -> (Vec<SessionMeta>, usize) {
        if let Some(conn) = inner.conn.as_ref() {
            let (sql_count, sql_page, count_params, page_params): (String, String, Vec<rusqlite::types::Value>, Vec<rusqlite::types::Value>) = match provider_ids {
                None => (
                    "SELECT COUNT(*) FROM catalog_sessions".into(),
                    format!("SELECT provider_id, session_id, title, summary, project_dir, created_at, last_active_at, source_path, resume_command FROM catalog_sessions {SQL_PAGE_ORDER} LIMIT ?1 OFFSET ?2"),
                    vec![], vec![(limit as i64).into(), (offset as i64).into()],
                ),
                Some(ids) if !ids.is_empty() => {
                    let placeholders = (1..=ids.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(",");
                    let vals: Vec<rusqlite::types::Value> = ids.iter().map(|s| s.clone().into()).collect();
                    let mut page_vals = vals.clone();
                    page_vals.push((limit as i64).into());
                    page_vals.push((offset as i64).into());
                    (
                        format!("SELECT COUNT(*) FROM catalog_sessions WHERE provider_id IN ({placeholders})"),
                        format!("SELECT provider_id, session_id, title, summary, project_dir, created_at, last_active_at, source_path, resume_command FROM catalog_sessions WHERE provider_id IN ({placeholders}) {SQL_PAGE_ORDER} LIMIT ?{} OFFSET ?{}", ids.len() + 1, ids.len() + 2),
                        vals,
                        page_vals,
                    )
                }
                Some(_) => return (Vec::new(), 0),
            };
            let total: usize = conn.query_row(&sql_count, rusqlite::params_from_iter(count_params.iter()), |r| r.get::<_, i64>(0))
                .map(|v| v.max(0) as usize).unwrap_or(0);
            let mut out = Vec::new();
            if let Ok(mut stmt) = conn.prepare(&sql_page) {
                if let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(page_params.iter()), row_to_meta) {
                    out.extend(rows.filter_map(Result::ok));
                }
            }
            return (out, total);
        }
        (Vec::new(), 0)
    }

    /// Pure in-memory page read: never opens SQLite or performs file I/O on the caller thread.
    pub fn page_from_memory(&self, offset: usize, limit: usize, provider_ids: Option<&[String]>) -> (Vec<SessionMeta>, usize) {
        let limit = limit.clamp(1, filebox_protocol::session_manager::MAX_PAGE_LIMIT);
        let mirror = self.mirror.read().unwrap_or_else(|e| e.into_inner());
        if mirror.complete {
            return mirror.page_memory(offset, limit, provider_ids);
        }
        drop(mirror);
        // Mirror budget exceeded (>32 MiB catalog): non-blocking SQL read if no writer holds the lock,
        // otherwise serve bounded mirror entries without ever stalling on SQLite write locks.
        match self.inner.try_lock() {
            Ok(inner) if inner.conn.is_some() => self.page_sql(&inner, offset, limit, provider_ids),
            Ok(_) | Err(TryLockError::WouldBlock) | Err(TryLockError::Poisoned(_)) => {
                self.mirror.read().unwrap_or_else(|e| e.into_inner()).page_memory(offset, limit, provider_ids)
            }
        }
    }

    pub fn source_paths(&self) -> Vec<(String, String)> {
        if self.mirror_ready.load(Ordering::Relaxed) {
            let mirror = self.mirror.read().unwrap_or_else(|e| e.into_inner());
            if mirror.complete {
                let mut set = std::collections::BTreeSet::new();
                for m in mirror.by_id.values() {
                    if let Some(sp) = m.source_path.as_ref().filter(|p| !p.is_empty()) {
                        set.insert((m.provider_id.clone(), sp.clone()));
                    }
                }
                return set.into_iter().collect();
            }
        }
        let mut inner = self.inner.lock_recover();
        self.ensure_connection(&mut inner).ok();
        let mut out = std::collections::BTreeSet::new();
        if let Some(conn) = inner.conn.as_ref() {
            if let Ok(mut stmt) = conn.prepare("SELECT DISTINCT provider_id, source_path FROM catalog_sessions WHERE source_path IS NOT NULL AND source_path != ''") {
                if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                    out.extend(rows.filter_map(Result::ok));
                }
            }
        }
        out.into_iter().collect()
    }

    pub fn count(&self) -> usize {
        self.row_count.load(Ordering::Relaxed)
    }

    pub fn catalog_bytes(&self) -> u64 {
        self.catalog_bytes.load(Ordering::Relaxed)
    }

    pub fn last_updated_at(&self) -> Option<i64> {
        let ms = self.last_updated_ms.load(Ordering::Relaxed);
        if ms > 0 { Some(ms) } else { None }
    }

    pub fn complete_providers(&self) -> Vec<String> {
        self.inner.lock_recover().complete_providers.clone()
    }

    pub fn storage_status(&self) -> (String, Option<String>) {
        let warning = self.storage_warning.read().unwrap_or_else(|e| e.into_inner()).clone();
        if self.memory_only_flag.load(Ordering::Relaxed) {
            ("memory".into(), warning)
        } else {
            ("sqlite".into(), warning)
        }
    }

    /// Clear only Filebox's metadata cache rows; AI session sources are never touched.
    pub fn clear(&self) -> Result<(), String> {
        let mut inner = self.inner.lock_recover();
        if let Some(conn) = inner.conn.as_ref() {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM catalog_sessions", []).map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM catalog_meta", []).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            self.catalog_bytes.store(page_size_bytes(conn), Ordering::Relaxed);
        }
        inner.complete_providers.clear();
        self.row_count.store(0, Ordering::Relaxed);
        self.last_updated_ms.store(0, Ordering::Relaxed);
        self.mirror.write().unwrap_or_else(|e| e.into_inner()).clear();
        self.mirror_ready.store(true, Ordering::Relaxed);
        Ok(())
    }
}

fn row_to_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionMeta> {
    let source_path: Option<String> = row.get(7)?;
    Ok(SessionMeta {
        provider_id: row.get(0)?,
        session_id: row.get(1)?,
        title: row.get(2)?,
        summary: row.get(3)?,
        project_dir: row.get(4)?,
        created_at: row.get(5)?,
        last_active_at: row.get(6)?,
        source_path: source_path.filter(|s| !s.is_empty()),
        resume_command: row.get(8)?,
    })
}

struct StoredMeta {
    last_updated_at: Option<i64>,
    complete_providers: Vec<String>,
}

fn read_catalog_meta(conn: &Connection) -> rusqlite::Result<StoredMeta> {
    let ts: Option<String> = conn.query_row(
        "SELECT value FROM catalog_meta WHERE key='last_updated_at'", [], |r| r.get(0),
    ).optional()?;
    let providers: Option<String> = conn.query_row(
        "SELECT value FROM catalog_meta WHERE key='complete_providers'", [], |r| r.get(0),
    ).optional()?;
    Ok(StoredMeta {
        last_updated_at: ts.and_then(|s| s.parse().ok()),
        complete_providers: providers.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default(),
    })
}

fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version != CATALOG_SCHEMA_VERSION {
        conn.execute_batch(
            "DROP TABLE IF EXISTS catalog_sessions;
             DROP TABLE IF EXISTS catalog_meta;",
        )?;
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS catalog_sessions (
             provider_id TEXT NOT NULL,
             session_id TEXT NOT NULL,
             title TEXT,
             summary TEXT,
             project_dir TEXT,
             created_at INTEGER,
             last_active_at INTEGER,
             source_path TEXT NOT NULL DEFAULT '',
             resume_command TEXT,
             source_size INTEGER NOT NULL DEFAULT 0,
             source_mtime_ns INTEGER,
             parse_version INTEGER NOT NULL DEFAULT 1,
             last_verified INTEGER NOT NULL DEFAULT 0,
             scan_generation INTEGER NOT NULL DEFAULT 0,
             index_state TEXT NOT NULL DEFAULT 'valid',
             error_state TEXT,
             PRIMARY KEY (provider_id, session_id, source_path)
         );
         CREATE INDEX IF NOT EXISTS idx_catalog_active ON catalog_sessions(last_active_at DESC, created_at DESC);
         CREATE INDEX IF NOT EXISTS idx_catalog_provider ON catalog_sessions(provider_id, last_active_at DESC);
         CREATE TABLE IF NOT EXISTS catalog_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )?;
    conn.pragma_update(None, "user_version", CATALOG_SCHEMA_VERSION)?;
    Ok(())
}

fn page_size_bytes(conn: &Connection) -> u64 {
    let pages: i64 = conn.pragma_query_value(None, "page_count", |r| r.get(0)).unwrap_or(0);
    let page_size: i64 = conn.pragma_query_value(None, "page_size", |r| r.get(0)).unwrap_or(4096);
    (pages.max(0) as u64).saturating_mul(page_size.max(0) as u64)
}

pub fn db_file_size(path: &Path) -> u64 {
    let main = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let wal = std::fs::metadata(format!("{}-wal", path.display())).map(|m| m.len()).unwrap_or(0);
    main.saturating_add(wal)
}

fn quarantine_db_files(path: &Path) {
    let corrupt = path.with_extension("db.corrupt");
    for suffix in ["-wal", "-shm"] {
        let mut p = path.as_os_str().to_owned();
        p.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(p));
    }
    let _ = std::fs::remove_file(&corrupt);
    if path.exists() {
        let _ = std::fs::rename(path, &corrupt);
    }
}

fn is_corruption_err(e: &rusqlite::Error) -> bool {
    matches!(
        e.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    )
}

pub fn is_disk_full(e: &rusqlite::Error) -> bool {
    matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DiskFull))
        || e.to_string().to_ascii_lowercase().contains("disk is full")
}
// </FILEBOX_SPECIFIC_CODE>
