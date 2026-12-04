//! Workspace find/content search (fd/rg-like) without shelling out.
//!
//! Uses the same crates ripgrep/fd are built on (`ignore` for walking,
//! `regex` for matching). Path safety matches `fs.rs`: enabled root,
//! canonicalize + starts_with, denylist, no symlink follow.

use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use filebox_protocol::denylist;
use filebox_protocol::resources::RootConfig;
use filebox_protocol::search::{
    SearchContextLine, SearchHit, SearchMode, SearchResult,
};
use ignore::{WalkBuilder, WalkState};
use regex::RegexBuilder;

const DEFAULT_MAX_RESULTS: usize = 80;
const HARD_MAX_RESULTS_FIND: usize = 500;
const HARD_MAX_RESULTS_FOLDERS: usize = 500;
const HARD_MAX_RESULTS_CONTENT: usize = 80;
const DEFAULT_CONTEXT: usize = 10;
const HARD_MAX_CONTEXT: usize = 20;
const MAX_CONTENT_FILE_BYTES: u64 = 1024 * 1024; // 1 MiB — skip huge files
const MAX_LINE_CHARS: usize = 300;
const MAX_SCANNED_FIND: u64 = 200_000;
const MAX_SCANNED_FOLDERS: u64 = 200_000;
const MAX_SCANNED_CONTENT: u64 = 100_000;
/// Soft cap on serialized payload size (hub body limit is 1 MiB).
const MAX_RESULT_BYTES: usize = 512 * 1024;
/// Soft wall-clock cap; hub allows longer waits + cancel. Prefer truncated
/// results over hanging forever.
const SEARCH_DEADLINE: Duration = Duration::from_secs(9 * 60);
/// Coalesce progress so large trees don't flood the hub SSE fanout / UI.
const PROGRESS_EVERY_FILES: u64 = 256;
const PROGRESS_EVERY_FOLDERS: u64 = 128;
const PROGRESS_EVERY: Duration = Duration::from_millis(750);

fn search_threads(max_depth: Option<u32>) -> usize {
    if max_depth == Some(1) {
        return 1;
    }
    // Keep concurrency polite on shared HPC login nodes and small VPS boxes.
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(2, 4)
}

struct NameQuery {
    needle: String,
    needle_is_ascii: bool,
    has_slash: bool,
}

impl NameQuery {
    fn new(raw: &str) -> Self {
        let normalized = raw.replace('\\', "/");
        let trimmed = normalized.trim_matches('/').to_lowercase();
        let needle_is_ascii = trimmed.is_ascii();
        let has_slash = trimmed.contains('/');
        Self {
            needle: trimmed,
            needle_is_ascii,
            has_slash,
        }
    }

    fn matches_leaf(&self, leaf_name: &str) -> bool {
        if self.needle.is_empty() {
            return true;
        }
        if self.needle_is_ascii && leaf_name.is_ascii() {
            return contains_ascii_ci(leaf_name, &self.needle);
        }
        leaf_name.to_lowercase().contains(&self.needle)
    }

    fn matches_path(&self, rel_no_leading_slash: &str) -> bool {
        if self.needle.is_empty() {
            return true;
        }
        let rel_lower = rel_no_leading_slash.to_lowercase();
        match rel_lower.rfind(&self.needle) {
            Some(pos) => !rel_lower[pos + self.needle.len()..].contains('/'),
            None => false,
        }
    }
}

#[inline]
fn contains_ascii_ci(haystack: &str, needle_lower_ascii: &str) -> bool {
    let hb = haystack.as_bytes();
    let nb = needle_lower_ascii.as_bytes();
    if nb.is_empty() {
        return true;
    }
    if nb.len() > hb.len() {
        return false;
    }
    let first = nb[0];
    let last_start = hb.len() - nb.len();
    for i in 0..=last_start {
        if hb[i].to_ascii_lowercase() == first
            && hb[i..i + nb.len()]
                .iter()
                .zip(nb.iter())
                .all(|(h, n)| h.to_ascii_lowercase() == *n)
        {
            return true;
        }
    }
    false
}

pub struct SearchParams {
    pub mode: SearchMode,
    pub root: String,
    /// Directory within the root to search (rg/fd scope). Must be a directory.
    pub path: String,
    pub query: String,
    pub extensions: Vec<String>,
    pub max_results: Option<u32>,
    pub context: Option<u32>,
    /// Path-component names to prune (from the UI per request).
    pub ignore: Vec<String>,
    /// Max directory depth under the search start. `None` / `0` = unlimited.
    /// `1` = entries directly inside the start folder (walkdir depth semantics).
    pub max_depth: Option<u32>,
    /// Cooperative cancel — checked between entries / lines.
    pub cancel: Option<Arc<AtomicBool>>,
    /// Optional progress hook: (scanned_entries, hit_count).
    pub on_progress: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
}

pub fn run_search(roots: &[RootConfig], params: SearchParams) -> Result<SearchResult, String> {
    let hard_max = match params.mode {
        SearchMode::Find => HARD_MAX_RESULTS_FIND,
        SearchMode::Folders => HARD_MAX_RESULTS_FOLDERS,
        SearchMode::Content => HARD_MAX_RESULTS_CONTENT,
    };
    let max_results = params
        .max_results
        .map(|n| n as usize)
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, hard_max);
    let context = params
        .context
        .map(|n| n as usize)
        .unwrap_or(DEFAULT_CONTEXT)
        .min(HARD_MAX_CONTEXT);

    let start_rel = if params.path.is_empty() {
        "/"
    } else {
        params.path.as_str()
    };
    if start_rel.contains('\0') {
        return Err("Path must not contain NUL".to_string());
    }
    let (start, root_canonical) = crate::fs::resolve_path(roots, &params.root, start_rel)?;

    if !start.is_dir() {
        return Err(format!(
            "Search path is not a directory: {}{}",
            params.root, start_rel
        ));
    }

    // Check start directory once upfront: `WalkParallel::filter_entry` does not
    // filter depth 0, and checking here also avoids spawning workers when the
    // start folder itself is ignored, denied, or a sensitive virtual path.
    if !start.starts_with(&root_canonical) || is_sensitive_virtual_path(&start) {
        return Ok(SearchResult {
            hits: vec![],
            truncated: false,
            scanned: 0,
        });
    }
    let Ok(start_rel_path) = start.strip_prefix(&root_canonical) else {
        return Ok(SearchResult {
            hits: vec![],
            truncated: false,
            scanned: 0,
        });
    };
    let start_rel_no_leading = format_rel_no_leading(start_rel_path);
    if !start_rel_no_leading.is_empty()
        && (path_has_ignored_component(start_rel_path, &params.ignore)
            || denylist::is_denied(&start_rel_no_leading))
    {
        return Ok(SearchResult {
            hits: vec![],
            truncated: false,
            scanned: 0,
        });
    }

    let exts: Vec<String> = if params.mode == SearchMode::Folders {
        Vec::new()
    } else {
        params
            .extensions
            .iter()
            .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|e| !e.is_empty())
            .collect()
    };

    let name_query = NameQuery::new(&params.query);
    let content_re = if params.mode == SearchMode::Content {
        if params.query.is_empty() {
            return Err("Content search requires a non-empty query".to_string());
        }
        Some(
            RegexBuilder::new(&params.query)
                .case_insensitive(true)
                .size_limit(1 << 20)
                .dfa_size_limit(1 << 20)
                .build()
                .map_err(|e| format!("Invalid regex: {}", e))?,
        )
    } else {
        None
    };

    let deadline = Instant::now() + SEARCH_DEADLINE;
    let max_scanned = match params.mode {
        SearchMode::Find => MAX_SCANNED_FIND,
        SearchMode::Folders => MAX_SCANNED_FOLDERS,
        SearchMode::Content => MAX_SCANNED_CONTENT,
    };
    let progress_every_entries = match params.mode {
        SearchMode::Folders => PROGRESS_EVERY_FOLDERS,
        SearchMode::Find | SearchMode::Content => PROGRESS_EVERY_FILES,
    };
    let cancel = params.cancel.clone();
    let on_progress = params.on_progress.clone();
    let last_progress = Mutex::new(
        Instant::now()
            .checked_sub(PROGRESS_EVERY)
            .unwrap_or_else(Instant::now),
    );
    let scanned = AtomicU64::new(0);
    let truncated = AtomicBool::new(false);
    let cancelled = AtomicBool::new(false);
    let stop = AtomicBool::new(false);

    struct ResultCollector {
        hits: Vec<(usize, SearchHit)>,
        approx_bytes: usize,
    }
    let results = Mutex::new(ResultCollector {
        hits: Vec::new(),
        approx_bytes: 64,
    });

    let root_canonical_for_filter = root_canonical.clone();
    let ignore_names = params.ignore.clone();
    let folders_only = params.mode == SearchMode::Folders;
    let mut builder = WalkBuilder::new(&start);
    builder
        .hidden(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .follow_links(false)
        .standard_filters(false)
        .threads(search_threads(params.max_depth))
        // Prune during the walk (do not descend). Returning false here skips
        // the whole subtree so ignored/denied dirs never burn scan budget.
        .filter_entry(move |entry| {
            // In folder mode, skip non-directories immediately (d_type check,
            // no symlink follow) before doing any path or denylist work.
            if folders_only
                && entry.depth() > 0
                && !entry.file_type().is_some_and(|t| t.is_dir())
            {
                return false;
            }
            let abs = entry.path();
            if !abs.starts_with(&root_canonical_for_filter) || is_sensitive_virtual_path(abs) {
                return false;
            }
            let Ok(rel) = abs.strip_prefix(&root_canonical_for_filter) else {
                return false;
            };
            if rel.as_os_str().is_empty() {
                return true;
            }
            if entry.depth() == 0 {
                if path_has_ignored_component(rel, &ignore_names) {
                    return false;
                }
            } else if !ignore_names.is_empty() {
                if let Some(name) = entry.file_name().to_str() {
                    if ignore_names.iter().any(|ig| ig.eq_ignore_ascii_case(name)) {
                        return false;
                    }
                }
            }
            let rel_cow = rel.to_string_lossy();
            if rel_cow.contains('\\') {
                !denylist::is_denied(&rel_cow.replace('\\', "/"))
            } else {
                !denylist::is_denied(&rel_cow)
            }
        });
    // walkdir: depth 0 = start path; depth 1 = its immediate children.
    // UI "max depth" N means search at most N levels under the start folder.
    if let Some(depth) = params.max_depth.filter(|d| *d > 0) {
        builder.max_depth(Some(depth as usize));
    }

    let walker = builder.build_parallel();
    let root_name = params.root.as_str();
    let mode = params.mode;
    let exts_ref = &exts;
    let name_query_ref = &name_query;
    let content_re_ref = content_re.as_ref();
    let root_canonical_ref = &root_canonical;
    let cancel_ref = cancel.as_deref();
    let on_progress_ref = on_progress.as_ref();

    walker.run(|| {
        Box::new(|entry_res| {
            if stop.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            if cancel_ref.is_some_and(|c| c.load(Ordering::Relaxed)) {
                cancelled.store(true, Ordering::Relaxed);
                stop.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }

            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => return WalkState::Continue,
            };

            // DirEntry::file_type does not follow symlinks — only accept real
            // directories in Folders mode, or real files in Find/Content mode.
            if mode == SearchMode::Folders {
                if entry.depth() == 0 {
                    return WalkState::Continue;
                }
                if !entry.file_type().is_some_and(|t| t.is_dir()) {
                    return WalkState::Continue;
                }
            } else if !entry.file_type().is_some_and(|t| t.is_file()) {
                return WalkState::Continue;
            }

            let abs = entry.path();
            if !abs.starts_with(root_canonical_ref) || is_sensitive_virtual_path(abs) {
                return WalkState::Continue;
            }

            let Ok(rel) = abs.strip_prefix(root_canonical_ref) else {
                return WalkState::Continue;
            };

            // Count / deadline / progress before extension filtering so a narrow
            // type filter on a huge tree still terminates and stays visible.
            let cur_scanned = scanned.fetch_add(1, Ordering::Relaxed) + 1;
            if cur_scanned > max_scanned || Instant::now() >= deadline {
                truncated.store(true, Ordering::Relaxed);
                stop.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }

            if let Some(cb) = on_progress_ref {
                if let Ok(mut lp) = last_progress.try_lock() {
                    if cur_scanned == 1
                        || cur_scanned % progress_every_entries == 0
                        || lp.elapsed() >= PROGRESS_EVERY
                    {
                        let latest_scanned = scanned.load(Ordering::Relaxed).min(max_scanned);
                        let hit_count =
                            results.lock().map(|r| r.hits.len() as u64).unwrap_or(0);
                        cb(latest_scanned, hit_count);
                        *lp = Instant::now();
                    }
                }
            }

            if !exts_ref.is_empty() {
                let ext = abs
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("");
                if !exts_ref.iter().any(|e| e.eq_ignore_ascii_case(ext)) {
                    return WalkState::Continue;
                }
            }

            match mode {
                SearchMode::Find | SearchMode::Folders => {
                    let is_dir = mode == SearchMode::Folders;
                    let rel_no_slash = if name_query_ref.has_slash {
                        let rel_no_slash = format_rel_no_leading(rel);
                        if !name_query_ref.matches_path(&rel_no_slash) {
                            return WalkState::Continue;
                        }
                        rel_no_slash
                    } else {
                        let leaf = abs
                            .file_name()
                            .map(|n| n.to_string_lossy())
                            .unwrap_or_default();
                        if !name_query_ref.matches_leaf(&leaf) {
                            return WalkState::Continue;
                        }
                        format_rel_no_leading(rel)
                    };
                    // Check private config ONLY on file matches (avoids stat/canonicalize on non-matches).
                    if !is_dir && crate::config::is_private_config(abs) {
                        return WalkState::Continue;
                    }
                    let rel_str = format!("/{rel_no_slash}");
                    let mut res = results.lock().unwrap_or_else(|e| e.into_inner());
                    if res.hits.len() >= max_results || res.approx_bytes >= MAX_RESULT_BYTES {
                        truncated.store(true, Ordering::Relaxed);
                        stop.store(true, Ordering::Relaxed);
                        return WalkState::Quit;
                    }
                    res.approx_bytes += rel_str.len() + 40;
                    res.hits.push((
                        entry.depth(),
                        SearchHit {
                            root: root_name.to_string(),
                            path: rel_str,
                            line: None,
                            context: vec![],
                            is_dir,
                        },
                    ));
                    if res.hits.len() >= max_results || res.approx_bytes >= MAX_RESULT_BYTES {
                        truncated.store(true, Ordering::Relaxed);
                        stop.store(true, Ordering::Relaxed);
                        return WalkState::Quit;
                    }
                }
                SearchMode::Content => {
                    let re = content_re_ref.unwrap();
                    let rel_str = format_rel(rel);
                    let mut local_hits = Vec::new();
                    match match_file_content(
                        root_canonical_ref,
                        abs,
                        rel,
                        root_name,
                        &rel_str,
                        re,
                        context,
                        max_results,
                        &mut local_hits,
                        cancel_ref,
                    ) {
                        Ok(()) => {}
                        Err(MatchFileError::Cancelled) => {
                            cancelled.store(true, Ordering::Relaxed);
                            stop.store(true, Ordering::Relaxed);
                            return WalkState::Quit;
                        }
                    }
                    if !local_hits.is_empty() {
                        let depth = entry.depth();
                        let mut res = results.lock().unwrap_or_else(|e| e.into_inner());
                        for hit in local_hits {
                            if res.hits.len() >= max_results
                                || res.approx_bytes >= MAX_RESULT_BYTES
                            {
                                truncated.store(true, Ordering::Relaxed);
                                stop.store(true, Ordering::Relaxed);
                                return WalkState::Quit;
                            }
                            res.approx_bytes += hit.path.len() + 48;
                            for line in &hit.context {
                                res.approx_bytes += line.text.len() + 24;
                            }
                            res.hits.push((depth, hit));
                            if res.hits.len() >= max_results
                                || res.approx_bytes >= MAX_RESULT_BYTES
                            {
                                truncated.store(true, Ordering::Relaxed);
                                stop.store(true, Ordering::Relaxed);
                                return WalkState::Quit;
                            }
                        }
                    }
                }
            }

            WalkState::Continue
        })
    });

    if cancelled.load(Ordering::Relaxed)
        || cancel.as_ref().is_some_and(|c| c.load(Ordering::Relaxed))
    {
        return Err("cancelled".to_string());
    }

    let mut collected = results.into_inner().unwrap_or_else(|e| e.into_inner()).hits;
    if mode == SearchMode::Folders {
        // Deterministic shallow-first, then alphabetical order.
        collected.sort_by(|(da, a), (db, b)| da.cmp(db).then_with(|| a.path.cmp(&b.path)));
    }
    let final_hits = collected.into_iter().map(|(_, hit)| hit).collect();
    let final_scanned = scanned.load(Ordering::Relaxed).min(max_scanned);
    Ok(SearchResult {
        hits: final_hits,
        truncated: truncated.load(Ordering::Relaxed),
        scanned: final_scanned,
    })
}

fn format_rel_no_leading(rel: &Path) -> String {
    let s = rel.to_string_lossy();
    if s.contains('\\') {
        s.replace('\\', "/")
    } else {
        s.into_owned()
    }
}

fn format_rel(rel: &Path) -> String {
    let s = format_rel_no_leading(rel);
    if s.is_empty() {
        "/".to_string()
    } else {
        format!("/{s}")
    }
}

/// True when any path component equals an ignore name (case-insensitive).
fn path_has_ignored_component(rel: &Path, names: &[String]) -> bool {
    if names.is_empty() {
        return false;
    }
    for component in rel.components() {
        let std::path::Component::Normal(os) = component else {
            continue;
        };
        let Some(name) = os.to_str() else {
            continue;
        };
        if names
            .iter()
            .any(|ignored| ignored.eq_ignore_ascii_case(name))
        {
            return true;
        }
    }
    false
}

enum MatchFileError {
    Cancelled,
}

/// Check cancel every N lines inside a single file so a huge file cannot
/// ignore Cancel until EOF (still cooperative — blocked reads may stall).
const CANCEL_CHECK_EVERY_LINES: u64 = 256;

fn match_file_content(
    root_canonical: &Path,
    abs: &Path,
    rel: &Path,
    root: &str,
    rel_str: &str,
    re: &regex::Regex,
    context: usize,
    max_results: usize,
    hits: &mut Vec<SearchHit>,
    cancel: Option<&AtomicBool>,
) -> Result<(), MatchFileError> {
    // symlink_metadata does not follow — reject links / non-regular files.
    let meta = match fs::symlink_metadata(abs) {
        Ok(m) => m,
        Err(_) => return Ok(()),
    };
    if !meta.file_type().is_file() || meta.len() > MAX_CONTENT_FILE_BYTES {
        return Ok(());
    }

    // Same openat + O_NOFOLLOW chain as fs reads: refuse intermediate symlink
    // swaps that could redirect past the root after the walker's canonicalize.
    let file = match crate::fs::open_resolved_leaf(root_canonical, rel, abs) {
        Ok(f) => f,
        Err(_) => return Ok(()),
    };
    let mut reader = BufReader::new(file);

    // Reject obvious binary: null in the first 8KiB.
    let mut probe = [0u8; 8192];
    let n = match reader.read(&mut probe) {
        Ok(n) => n,
        Err(_) => return Ok(()),
    };
    if probe[..n].contains(&0) {
        return Ok(());
    }
    if reader.seek(SeekFrom::Start(0)).is_err() {
        return Ok(());
    }

    let mut before: VecDeque<(u64, String)> = VecDeque::with_capacity(context + 1);
    let mut pending_after: usize = 0;
    let mut current: Option<SearchHit> = None;
    let mut line_no: u64 = 0;

    for line_res in reader.lines() {
        if line_no > 0
            && line_no % CANCEL_CHECK_EVERY_LINES == 0
            && cancel.is_some_and(|c| c.load(Ordering::Relaxed))
        {
            return Err(MatchFileError::Cancelled);
        }
        let raw = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        line_no += 1;
        let text = truncate_line(&raw);
        let is_match = re.is_match(&raw);

        if is_match {
            // Close any open hit (even if after-context was incomplete).
            if let Some(hit) = current.take() {
                hits.push(hit);
                if hits.len() >= max_results {
                    return Ok(());
                }
            }
            let mut ctx = Vec::with_capacity(context * 2 + 1);
            for (ln, t) in &before {
                ctx.push(SearchContextLine {
                    line: *ln,
                    text: t.clone(),
                    is_match: false,
                });
            }
            ctx.push(SearchContextLine {
                line: line_no,
                text: text.clone(),
                is_match: true,
            });
            current = Some(SearchHit {
                root: root.to_string(),
                path: rel_str.to_string(),
                line: Some(line_no),
                context: ctx,
                is_dir: false,
            });
            pending_after = context;
            if pending_after == 0 {
                hits.push(current.take().unwrap());
                if hits.len() >= max_results {
                    return Ok(());
                }
            }
        } else if let Some(hit) = current.as_mut() {
            if pending_after > 0 {
                hit.context.push(SearchContextLine {
                    line: line_no,
                    text: text.clone(),
                    is_match: false,
                });
                pending_after -= 1;
                if pending_after == 0 {
                    hits.push(current.take().unwrap());
                    if hits.len() >= max_results {
                        return Ok(());
                    }
                }
            }
        }

        before.push_back((line_no, text));
        if before.len() > context {
            before.pop_front();
        }
    }

    if let Some(hit) = current {
        hits.push(hit);
    }
    Ok(())
}

fn truncate_line(s: &str) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= MAX_LINE_CHARS {
            out.push('…');
            break;
        }
        // Keep output JSON-friendly / UI-safe: drop control chars except tab.
        if ch == '\t' || !ch.is_control() {
            out.push(ch);
        }
    }
    out
}

#[cfg(unix)]
fn is_sensitive_virtual_path(path: &Path) -> bool {
    ["/proc", "/sys", "/dev/fd", "/dev/mapper"]
        .iter()
        .map(Path::new)
        .any(|blocked| path == blocked || path.starts_with(blocked))
}

#[cfg(not(unix))]
fn is_sensitive_virtual_path(_path: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use filebox_protocol::resources::RootConfig;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn root(name: &str, path: PathBuf) -> RootConfig {
        RootConfig {
            name: name.to_string(),
            path: path.to_string_lossy().to_string(),
            enabled: true,
            pinned_folders: vec![],
        }
    }

    #[test]
    fn find_filters_by_extension_and_name() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("alpha.rs"), "fn a() {}").unwrap();
        fs::write(dir.path().join("beta.ts"), "export {}").unwrap();
        fs::write(dir.path().join("gamma.rs"), "fn g() {}").unwrap();
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("sub/alpha_util.rs"), "fn u() {}").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Find,
                root: "ws".into(),
                path: "/".into(),
                query: "alpha".into(),
                extensions: vec!["rs".into()],
                max_results: Some(50),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();

        let names: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        assert!(names.contains(&"/alpha.rs"));
        assert!(names.contains(&"/sub/alpha_util.rs"));
        assert!(!names.iter().any(|p| p.ends_with("beta.ts")));
        assert!(!names.iter().any(|p| p.ends_with("gamma.rs")));
    }

    #[test]
    fn content_returns_context_lines() {
        let dir = tempdir().unwrap();
        let body = (1..=30)
            .map(|i| format!("line {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(dir.path().join("notes.txt"), body).unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "line 15".into(),
                extensions: vec!["txt".into()],
                max_results: Some(10),
                context: Some(2),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();

        assert_eq!(result.hits.len(), 1);
        let hit = &result.hits[0];
        assert_eq!(hit.line, Some(15));
        assert_eq!(hit.context.len(), 5); // 2 before + match + 2 after
        assert!(hit
            .context
            .iter()
            .any(|c| c.is_match && c.text.contains("line 15")));
        assert_eq!(hit.context.first().unwrap().line, 13);
        assert_eq!(hit.context.last().unwrap().line, 17);
    }

    #[test]
    fn content_adjacent_matches_do_not_duplicate_hits() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a.txt"), "foo\nfoo\nbar\n").unwrap();
        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "foo".into(),
                extensions: vec!["txt".into()],
                max_results: Some(20),
                context: Some(1),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert_eq!(result.hits.len(), 2);
        assert_eq!(result.hits[0].line, Some(1));
        assert_eq!(result.hits[1].line, Some(2));
    }

    #[test]
    fn denylist_skips_env_files_and_git_dir() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(".env"), "SECRET=1").unwrap();
        fs::create_dir_all(dir.path().join(".git")).unwrap();
        fs::write(dir.path().join(".git/config"), "SECRET=1").unwrap();
        fs::write(dir.path().join("ok.txt"), "SECRET=1").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "SECRET".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(1),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();

        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "/ok.txt");
    }

    #[test]
    fn find_skips_symlinks() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("real.rs"), "fn r() {}").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join("real.rs"),
                dir.path().join("link.rs"),
            )
            .unwrap();
        }
        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Find,
                root: "ws".into(),
                path: "/".into(),
                query: "".into(),
                extensions: vec!["rs".into()],
                max_results: Some(50),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let names: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        assert!(names.contains(&"/real.rs"));
        assert!(
            !names.iter().any(|p| p.ends_with("link.rs")),
            "symlinks must not appear as find hits"
        );
    }

    #[cfg(unix)]
    #[test]
    fn content_does_not_follow_symlink_escape() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "LEAK_MARKER").unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            dir.path().join("trap.txt"),
        )
        .unwrap();
        fs::write(dir.path().join("safe.txt"), "safe").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "LEAK_MARKER".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(1),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert!(
            result.hits.is_empty(),
            "must not read symlink targets outside the root"
        );
    }

    #[test]
    fn max_results_sets_truncated() {
        let dir = tempdir().unwrap();
        for i in 0..10 {
            fs::write(dir.path().join(format!("f{i}.txt")), "needle").unwrap();
        }
        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "needle".into(),
                extensions: vec!["txt".into()],
                max_results: Some(3),
                context: Some(0),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert_eq!(result.hits.len(), 3);
        assert!(result.truncated);
    }

    #[test]
    fn content_is_scoped_to_folder_path() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("src")).unwrap();
        fs::create_dir_all(dir.path().join("docs")).unwrap();
        fs::write(dir.path().join("src/a.rs"), "MARKER_IN_SRC").unwrap();
        fs::write(dir.path().join("docs/a.md"), "MARKER_IN_DOCS").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/src".into(),
                query: "MARKER_IN".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(0),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "/src/a.rs");
    }

    #[test]
    fn extensions_are_case_insensitive() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("Main.RS"), "fn main() { TODO }").unwrap();
        fs::write(dir.path().join("notes.TXT"), "TODO here").unwrap();
        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "TODO".into(),
                extensions: vec!["Rs".into(), "tXt".into()],
                max_results: Some(20),
                context: Some(0),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let paths: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        assert!(paths.iter().any(|p| p.eq_ignore_ascii_case("/Main.RS") || p.ends_with(".RS") || p.ends_with(".rs")));
        assert_eq!(result.hits.len(), 2, "both .RS and .TXT should match case-insensitively: {paths:?}");
    }

    #[test]
    fn cancel_flag_stops_search() {
        let dir = tempdir().unwrap();
        for i in 0..200 {
            fs::write(dir.path().join(format!("f{i}.txt")), "needle here").unwrap();
        }
        let roots = vec![root("ws", dir.path().to_path_buf())];
        let cancel = Arc::new(AtomicBool::new(true));
        let err = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "needle".into(),
                extensions: vec!["txt".into()],
                max_results: Some(50),
                context: Some(0),
                ignore: vec![],
                max_depth: None,
                cancel: Some(cancel),
                on_progress: None,
            },
        )
        .unwrap_err();
        assert_eq!(err, "cancelled");
    }

    #[test]
    fn scanned_counts_files_skipped_by_extension_filter() {
        let dir = tempdir().unwrap();
        for i in 0..20 {
            fs::write(dir.path().join(format!("n{i}.txt")), "needle").unwrap();
        }
        fs::write(dir.path().join("hit.rs"), "needle").unwrap();
        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "needle".into(),
                extensions: vec!["rs".into()],
                max_results: Some(20),
                context: Some(0),
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, "/hit.rs");
        assert!(
            result.scanned >= 21,
            "extension skips must still count toward scanned (got {})",
            result.scanned
        );
    }

    #[test]
    fn ignore_names_prune_venv_and_renv_trees() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("app.R"), "MARK").unwrap();
        fs::create_dir_all(dir.path().join("renv/library")).unwrap();
        fs::write(dir.path().join("renv/library/pkg.R"), "MARK").unwrap();
        fs::create_dir_all(dir.path().join("venv/lib")).unwrap();
        fs::write(dir.path().join("venv/lib/site.py"), "MARK").unwrap();
        fs::create_dir_all(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("src/ok.py"), "MARK").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "MARK".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(0),
                ignore: vec!["renv".into(), "venv".into()],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();

        let paths: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        assert!(paths.contains(&"/app.R"));
        assert!(paths.contains(&"/src/ok.py"));
        assert!(
            !paths.iter().any(|p| p.contains("renv") || p.contains("venv")),
            "dependency trees must be pruned: {paths:?}"
        );
        assert!(
            result.scanned <= 3,
            "expected only project files scanned, got {}",
            result.scanned
        );
    }

    #[test]
    fn max_depth_limits_directory_layers() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("root.txt"), "NEEDLE").unwrap();
        fs::create_dir_all(dir.path().join("a/b")).unwrap();
        fs::write(dir.path().join("a/mid.txt"), "NEEDLE").unwrap();
        fs::write(dir.path().join("a/b/deep.txt"), "NEEDLE").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        // depth 1 = start folder files only (immediate children of walk root).
        let shallow = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "NEEDLE".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(0),
                ignore: vec![],
                max_depth: Some(1),
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let shallow_paths: Vec<_> = shallow.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(shallow_paths, vec!["/root.txt"]);

        let deeper = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/".into(),
                query: "NEEDLE".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(0),
                ignore: vec![],
                max_depth: Some(2),
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let deeper_paths: Vec<_> = deeper.hits.iter().map(|h| h.path.as_str()).collect();
        assert!(deeper_paths.contains(&"/root.txt"));
        assert!(deeper_paths.contains(&"/a/mid.txt"));
        assert!(!deeper_paths.iter().any(|p| p.ends_with("deep.txt")));
    }


    #[test]
    fn ignore_still_applies_when_folder_is_ignored_name() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("node_modules/pkg")).unwrap();
        fs::write(dir.path().join("node_modules/pkg/lib.js"), "NEEDLE").unwrap();
        fs::write(dir.path().join("app.js"), "NEEDLE").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Content,
                root: "ws".into(),
                path: "/node_modules".into(),
                query: "NEEDLE".into(),
                extensions: vec![],
                max_results: Some(20),
                context: Some(0),
                ignore: vec!["node_modules".into()],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert!(
            result.hits.is_empty(),
            "explicit folder under an ignored name must still be pruned, got {:?}",
            result.hits.iter().map(|h| h.path.as_str()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn cancel_flag_stops_inside_large_file() {
        let dir = tempdir().unwrap();
        let mut body = String::new();
        for i in 0..800 {
            // No matches until late — cancel must fire mid-read, not via max_results.
            body.push_str(&format!("line {i}\n"));
        }
        body.push_str("needle at end\n");
        fs::write(dir.path().join("big.txt"), body).unwrap();
        let cancel = Arc::new(AtomicBool::new(true));
        let abs = dir.path().join("big.txt");
        let re = regex::RegexBuilder::new("needle")
            .case_insensitive(true)
            .build()
            .unwrap();
        let mut hits = Vec::new();
        let root_canonical = dir.path();
        let rel = Path::new("big.txt");
        let err = match_file_content(
            root_canonical,
            &abs,
            rel,
            "ws",
            "/big.txt",
            &re,
            0,
            50,
            &mut hits,
            Some(cancel.as_ref()),
        )
        .unwrap_err();
        assert!(matches!(err, MatchFileError::Cancelled));
        assert!(hits.is_empty());
    }

    #[test]
    fn folders_matches_name_and_marks_is_dir_skipping_files() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("results/exp1/plots")).unwrap();
        fs::create_dir_all(dir.path().join("archive/exp2")).unwrap();
        fs::create_dir_all(dir.path().join("docs")).unwrap();
        // Files matching "exp" must NOT appear in folder search.
        fs::write(dir.path().join("exp_notes.txt"), "hi").unwrap();
        fs::write(dir.path().join("results/exp1/exp_log.txt"), "hi").unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "exp".into(),
                // Stale extension filter must be ignored for folder search.
                extensions: vec!["rs".into()],
                max_results: Some(50),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();

        let paths: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(paths, vec!["/archive/exp2", "/results/exp1"]);
        assert!(result.hits.iter().all(|h| h.is_dir && h.line.is_none() && h.context.is_empty()));
        // Scanned counts directories only (5 dirs: archive, archive/exp2, docs, results, results/exp1, results/exp1/plots = 6).
        assert_eq!(result.scanned, 6);
    }

    #[test]
    fn folders_path_query_matches_leaf_without_flooding_children() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("runs/results/exp1/sub1/sub2")).unwrap();
        fs::create_dir_all(dir.path().join("runs/results/exp2")).unwrap();
        fs::create_dir_all(dir.path().join("other/exp1")).unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let result = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "results/exp".into(),
                extensions: vec![],
                max_results: Some(50),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();

        let paths: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(
            paths,
            vec!["/runs/results/exp1", "/runs/results/exp2"],
            "subdirectories under matched path must not flood hits: {paths:?}"
        );
    }

    #[test]
    fn folders_respects_max_depth_ignore_denylist_and_symlinks() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("alpha/beta/gamma")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/pkg")).unwrap();
        fs::create_dir_all(dir.path().join(".git/objects")).unwrap();
        fs::create_dir_all(dir.path().join(".config/gcloud/logs")).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join("alpha"),
                dir.path().join("alpha_link"),
            )
            .unwrap();
        }

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let shallow = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "".into(),
                extensions: vec![],
                max_results: Some(50),
                context: None,
                ignore: vec!["node_modules".into()],
                max_depth: Some(1),
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let shallow_paths: Vec<_> = shallow.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(shallow_paths, vec!["/.config", "/alpha"]);

        let all = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "".into(),
                extensions: vec![],
                max_results: Some(50),
                context: None,
                ignore: vec!["node_modules".into()],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let all_paths: Vec<_> = all.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(
            all_paths,
            vec!["/.config", "/alpha", "/alpha/beta", "/alpha/beta/gamma"]
        );
    }

    #[test]
    fn folders_orders_shallow_first_and_truncates_at_max_results() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("a/deep/match_deep")).unwrap();
        fs::create_dir_all(dir.path().join("match_top_b")).unwrap();
        fs::create_dir_all(dir.path().join("match_top_a")).unwrap();
        fs::create_dir_all(dir.path().join("b/match_mid")).unwrap();

        let roots = vec![root("ws", dir.path().to_path_buf())];
        let all = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "match".into(),
                extensions: vec![],
                max_results: Some(50),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        let all_paths: Vec<_> = all.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(
            all_paths,
            vec![
                "/match_top_a",
                "/match_top_b",
                "/b/match_mid",
                "/a/deep/match_deep",
            ]
        );
        assert!(!all.truncated);

        let capped = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "match".into(),
                extensions: vec![],
                max_results: Some(2),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert_eq!(capped.hits.len(), 2);
        assert!(capped.truncated);
    }

    #[test]
    fn folders_cancel_and_ignored_start_folder() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("node_modules/sub")).unwrap();
        fs::create_dir_all(dir.path().join("src/sub")).unwrap();
        let roots = vec![root("ws", dir.path().to_path_buf())];

        let ignored = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/node_modules".into(),
                query: "".into(),
                extensions: vec![],
                max_results: Some(20),
                context: None,
                ignore: vec!["node_modules".into()],
                max_depth: None,
                cancel: None,
                on_progress: None,
            },
        )
        .unwrap();
        assert!(ignored.hits.is_empty());

        let cancel = Arc::new(AtomicBool::new(true));
        let err = run_search(
            &roots,
            SearchParams {
                mode: SearchMode::Folders,
                root: "ws".into(),
                path: "/".into(),
                query: "".into(),
                extensions: vec![],
                max_results: Some(20),
                context: None,
                ignore: vec![],
                max_depth: None,
                cancel: Some(cancel),
                on_progress: None,
            },
        )
        .unwrap_err();
        assert_eq!(err, "cancelled");
    }
}
