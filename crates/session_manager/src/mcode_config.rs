// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); tool session source directory compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
pub fn data_dir() -> PathBuf {
    crate::settings::get_override_dir(&crate::app_config::AppType::Mcode)
        .or_else(|| crate::config::nonempty_env_path("MINIMAX_DATA_DIR"))
        .or_else(|| crate::config::nonempty_env_path("MAVIS_DATA_DIR"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".minimax"))
}
// </FILEBOX_SPECIFIC_CODE>

