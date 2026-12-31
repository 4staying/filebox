// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Step Code directory and config.toml sessionDir compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
use crate::error::AppError;

fn config_root() -> PathBuf {
    crate::settings::get_override_dir(&crate::app_config::AppType::StepCode)
        .or_else(|| crate::config::nonempty_env_path("STEPCODE_HOME"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".stepcode"))
}

pub fn get_stepcode_agent_dir() -> Result<PathBuf, AppError> {
    if let Some(env_dir) = crate::config::nonempty_env_path("STEP_CODING_AGENT_DIR") {
        return Ok(env_dir);
    }
    Ok(config_root().join("agent"))
}

pub fn read_stepcode_session_dir() -> Result<Option<String>, AppError> {
    let root = config_root();
    let path = root.join("config.toml");
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(AppError::Io(e)),
    };
    let doc: toml::Value = toml::from_str(&text)
        .map_err(|e| AppError::Config(format!("Invalid Step Code config {}: {e}", path.display())))?;
    Ok(doc.get("sessionDir").and_then(|v| v.as_str()).map(str::to_string))
}
// </FILEBOX_SPECIFIC_CODE>
