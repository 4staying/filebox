// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Copilot session state path and resume metadata string.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;

fn copilot_dir() -> PathBuf {
    crate::settings::get_override_dir(&crate::app_config::AppType::Copilot)
        .or_else(|| crate::config::nonempty_env_path("COPILOT_HOME"))
        .unwrap_or_else(|| crate::config::get_home_dir().join(".copilot"))
}

pub fn session_state_dir() -> PathBuf {
    copilot_dir().join("session-state")
}

// Pure resume command string metadata (never executed by filebox).
pub fn resume_command(session_id: &str) -> String {
    format!("copilot --resume={session_id}")
}
// </FILEBOX_SPECIFIC_CODE>
