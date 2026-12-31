// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src-tauri/src/opencode_config.rs (path resolution only).
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
// Kept only DB path resolution (OPENCODE_DB -> XDG_DATA_HOME/opencode -> ~/.local/share/opencode).
// Removed cc-switch provider JSON config editing and atomic_write usage.
use std::path::PathBuf;

pub fn get_opencode_db_path() -> PathBuf {
    let base = || crate::config::nonempty_env_path("XDG_DATA_HOME")
        .map(|p| p.join("opencode"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".local/share/opencode"));
    if let Some(custom) = crate::config::nonempty_env_path("OPENCODE_DB") {
        return if custom.is_absolute() { custom } else { base().join(custom) };
    }
    base().join("opencode.db")
}
// </FILEBOX_SPECIFIC_CODE>
