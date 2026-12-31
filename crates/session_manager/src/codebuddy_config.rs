// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); tool session source directory compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
pub fn data_dir() -> PathBuf {
    crate::settings::get_override_dir(&crate::app_config::AppType::Codebuddy)
        .or_else(|| crate::config::nonempty_env_path("CODEBUDDY_CONFIG_DIR"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".codebuddy"))
}
// </FILEBOX_SPECIFIC_CODE>

