// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); WorkBuddy data directory compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;

fn cn_dir() -> PathBuf {
    crate::settings::get_override_dir(&crate::app_config::AppType::WorkBuddy)
        .or_else(|| crate::config::nonempty_env_path("WORKBUDDY_CONFIG_DIR"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".workbuddy"))
}

fn global_dir() -> PathBuf {
    crate::config::nonempty_env_path("WORKBUDDY_AI_CONFIG_DIR")
        .unwrap_or_else(|| crate::config::get_home_dir().join(".workbuddy-ai"))
}

pub fn data_dir() -> PathBuf {
    cn_dir()
}

pub fn all_existing_data_dirs() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for dir in [cn_dir(), global_dir()] {
        if dir.is_dir() && !out.contains(&dir) {
            out.push(dir);
        }
    }
    out
}
// </FILEBOX_SPECIFIC_CODE>

