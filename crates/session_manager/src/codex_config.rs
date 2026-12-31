// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Codex config directory compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
use crate::error::AppError;
pub fn get_codex_config_dir() -> PathBuf {
    crate::settings::get_override_dir(&crate::app_config::AppType::Codex)
        .or_else(|| crate::config::nonempty_env_path("CODEX_HOME"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".codex"))
}
pub fn read_codex_config_text() -> Result<String, AppError> {
    let path = get_codex_config_dir().join("config.toml");
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(AppError::Io(e)),
    }
}
// </FILEBOX_SPECIFIC_CODE>
