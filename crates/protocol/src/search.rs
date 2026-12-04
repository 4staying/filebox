use serde::{Deserialize, Serialize};

/// Workspace search mode — find ≈ fd files, folders ≈ fd dirs, content ≈ rg.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SearchMode {
    Find,
    Folders,
    Content,
}

/// One line of ±context around a content match (or the match itself).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SearchContextLine {
    pub line: u64,
    pub text: String,
    pub is_match: bool,
}

fn is_false(v: &bool) -> bool {
    !*v
}

/// A single hit. Find/Folders fill `root`/`path` (`is_dir` set for folders);
/// content mode adds line + context.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SearchHit {
    pub root: String,
    /// Root-relative path with a leading `/`.
    pub path: String,
    /// 1-based match line for content search; omitted for find/folders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context: Vec<SearchContextLine>,
    /// True when this hit is a directory (populated by `SearchMode::Folders`).
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    /// True when the agent stopped early because `max_results` was hit.
    pub truncated: bool,
    /// Entries walked (files for find/content, folders for folders). Best-effort.
    #[serde(default)]
    pub scanned: u64,
}
