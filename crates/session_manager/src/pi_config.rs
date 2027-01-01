// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Pi agent directory and native session_dir defaults compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
use crate::error::AppError;

#[derive(Debug, Clone, Default)]
pub struct PiNativeDefaults {
    pub session_dir: Option<String>,
}

pub fn get_pi_agent_dir() -> Result<PathBuf, AppError> {
    if let Some(dir) = crate::settings::get_override_dir(&crate::app_config::AppType::Pi) {
        return Ok(dir);
    }
    if let Some(env_dir) = crate::config::nonempty_env_path("PI_CODING_AGENT_DIR") {
        return Ok(if env_dir.is_absolute() { env_dir } else { crate::config::get_home_dir().join(env_dir) });
    }
    Ok(crate::config::get_home_dir().join(".pi").join("agent"))
}

pub fn read_pi_native_defaults() -> Result<PiNativeDefaults, AppError> {
    let path = get_pi_agent_dir()?.join("settings.json");
    match std::fs::read(&path) {
        Ok(bytes) => {
            let value: serde_json::Value = serde_json::from_slice(&bytes)
                .map_err(|e| AppError::Config(format!("Invalid Pi settings JSON {}: {e}", path.display())))?;
            Ok(PiNativeDefaults {
                session_dir: value.get("sessionDir").and_then(|v| v.as_str()).map(str::to_string),
            })
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PiNativeDefaults::default()),
        Err(e) => Err(AppError::Io(e)),
    }
}
// </FILEBOX_SPECIFIC_CODE>
