// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Antigravity directory and resume metadata compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
use std::path::{Path, PathBuf};

fn agy_root_dir() -> PathBuf {
    override_root_dir().unwrap_or_else(|| crate::config::get_home_dir().join(".gemini"))
}

pub fn override_root_dir() -> Option<PathBuf> {
    crate::settings::get_override_dir(&crate::app_config::AppType::Agy).map(|dir| {
        if dir.file_name().is_some_and(|n| n == "antigravity-cli") {
            dir.parent().map(Path::to_path_buf).unwrap_or(dir)
        } else {
            dir
        }
    })
}

pub fn agy_dir() -> PathBuf {
    agy_root_dir().join("antigravity-cli")
}

// <FILEBOX_SPECIFIC_CODE>
// Replaces cc-switch's ~/.cc-switch/agy private profile root with filebox's own module storage root.
// Only scanned if directories exist; no cc-switch data is read or written.
pub fn key_profiles_root() -> PathBuf {
    crate::config::get_app_config_dir().join("agy")
}
// </FILEBOX_SPECIFIC_CODE>

// Pure resume command string metadata (never executed by filebox).
pub fn resume_command(gemini_dir: Option<&Path>, conversation: &str) -> String {
    match gemini_dir {
        Some(dir) => format!("agy --gemini_dir={} --conversation={conversation}", dir.to_string_lossy()),
        None => format!("agy --conversation={conversation}"),
    }
}

