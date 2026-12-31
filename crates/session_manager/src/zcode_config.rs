// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); ZCode usage database path compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
pub fn get_zcode_usage_db_path() -> PathBuf {
    let dir = crate::settings::get_override_dir(&crate::app_config::AppType::ZCode)
        .or_else(|| crate::config::nonempty_env_path("ZCODE_HOME"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".zcode"));
    dir.join("cli").join("db").join("db.sqlite")
}
// </FILEBOX_SPECIFIC_CODE>
