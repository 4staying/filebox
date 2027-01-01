// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); config path compatibility backed by filebox storage and native tool envs.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::{Path, PathBuf};
use serde::Serialize;
use crate::{app_config::AppType, error::AppError};

pub fn get_home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

// Filebox storage root for session_manager caches (never ~/.cc-switch).
pub fn get_app_config_dir() -> PathBuf {
    let storage = crate::storage::global_storage();
    let _ = storage.ensure_root_dir();
    storage.root_dir().to_path_buf()
}

pub fn nonempty_env_path(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).filter(|v| !v.is_empty()).and_then(|v| {
        let s = v.to_string_lossy();
        let t = s.trim();
        if t.is_empty() { None } else { Some(PathBuf::from(t)) }
    })
}

pub fn get_claude_config_dir() -> PathBuf {
    crate::settings::get_override_dir(&AppType::Claude)
        .or_else(|| nonempty_env_path("CLAUDE_CONFIG_DIR"))
        .unwrap_or_else(|| get_home_dir().join(".claude"))
}

// cc-switch test-only home override is not part of filebox runtime storage.
pub(crate) fn test_home_override() -> Option<PathBuf> { None }

pub(crate) fn is_wsl_path(path: &Path) -> bool {
    if cfg!(windows) {
        path.to_string_lossy().replace('/', "\\").to_ascii_lowercase().starts_with("\\\\wsl")
    } else {
        false
    }
}

pub(crate) fn derive_wsl_home_dir(path: &Path) -> Option<PathBuf> {
    if !is_wsl_path(path) { return None; }
    let comps: Vec<_> = path.components().collect();
    for i in 0..comps.len() {
        let part = comps[i].as_os_str().to_string_lossy();
        if part.eq_ignore_ascii_case("home") && i + 1 < comps.len() {
            let mut out = PathBuf::new();
            for c in &comps[..=i + 1] { out.push(c.as_os_str()); }
            return Some(out);
        }
        if part.eq_ignore_ascii_case("root") {
            let mut out = PathBuf::new();
            for c in &comps[..=i] { out.push(c.as_os_str()); }
            return Some(out);
        }
    }
    None
}

// Upstream session_manager only reaches these write hooks from file deletion paths, which filebox disables.
// Module-owned storage writes use storage.rs directly instead.
pub fn write_json_file<T: Serialize>(_path: &Path, _data: &T) -> Result<(), AppError> {
    Err(AppError::Message("File write is disabled in filebox session_manager (read-only browsing)".into()))
}
pub fn atomic_write(_path: &Path, _data: &[u8]) -> Result<(), AppError> {
    Err(AppError::Message("File write is disabled in filebox session_manager (read-only browsing)".into()))
}
pub fn atomic_write_private(path: &Path, data: &[u8]) -> Result<(), AppError> {
    atomic_write(path, data)
}
// </FILEBOX_SPECIFIC_CODE>
