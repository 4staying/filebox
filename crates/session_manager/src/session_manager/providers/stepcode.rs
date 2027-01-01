// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src-tauri/src/session_manager/providers/stepcode.rs
// Ported into filebox; local edits and deletions are delimited by <FILEBOX_SPECIFIC_CODE> and </FILEBOX_SPECIFIC_CODE> markers.
//! Step Code 会话：格式沿用 Pi（会话树、活动分支、转录块），共用 `pi::Dialect`。

use super::pi::{self, Dialect, SessionLayout, SessionRootResolution};
use crate::session_manager::{SessionMessage, SessionMeta};
use std::cell::OnceCell;
use std::path::{Path, PathBuf};

pub(crate) const STEPCODE: Dialect = Dialect {
    provider_id: "stepcode",
    label: "Step Code",
    resolve_root: resolve_session_root,
    title_slot: false,
    model_selector: false,
};

fn nonempty_env(name: &str) -> Option<String> {
    std::env::var_os(name)
        .map(|v| v.to_string_lossy().trim().to_string())
        .filter(|v| !v.is_empty())
}

fn resolve_session_root() -> SessionRootResolution {
    let home = crate::config::get_home_dir();
    let classify =
        |v: &str, src| pi::classify_configured_session_dir(STEPCODE.label, v, &home, src);
    if let Some(dir) = nonempty_env("STEP_CODING_AGENT_SESSION_DIR") {
        return classify(&dir, "environment");
    }
    let unavail = |e: crate::AppError| SessionRootResolution::Unavailable {
        reason: e.to_string(),
    };
    match crate::stepcode_config::read_stepcode_session_dir() {
        Ok(Some(v)) if !v.is_empty() => return classify(&v, "config.toml"),
        Ok(_) => {}
        Err(e) => return unavail(e),
    }
    crate::stepcode_config::get_stepcode_agent_dir().map_or_else(unavail, |dir| {
        SessionRootResolution::Available {
            root: dir.join("sessions"),
            layout: SessionLayout::ProjectDirectories,
        }
    })
}

pub fn session_roots() -> Vec<PathBuf> {
    pi::session_roots_for(&STEPCODE)
}
pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut super::utils::ScanStatus::default())
}
pub(crate) fn scan_sessions_with_status(status: &mut super::utils::ScanStatus) -> Vec<SessionMeta> {
    let binary = OnceCell::new();
    pi::scan_sessions_for_with_status(&STEPCODE, status, &|source| {
        resume_command(
            source,
            binary
                .get_or_init(crate::commands::resolve_verified_step_binary)
                .as_deref(),
        )
    })
}
pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    pi::load_messages_for(&STEPCODE, path)
}
pub fn delete_session(root: &Path, path: &Path, session_id: &str) -> Result<bool, String> {
    pi::delete_session_for(&STEPCODE, root, path, session_id)
}

fn resume_command(source: &str, bin: Option<&Path>) -> Result<Option<String>, String> {
    let Some(bin) = bin else {
        // Keep the transcript readable without falling back to a different step on PATH.
        return Ok(None);
    };
    let home = crate::config::get_home_dir();
    let agent = crate::stepcode_config::get_stepcode_agent_dir().map_err(|e| e.to_string())?;
    let agent_str = || agent.to_string_lossy().into_owned();
    let mut vars: Vec<(&str, String)> = Vec::new();
    if nonempty_env("STEP_CODING_AGENT_DIR").is_some() {
        vars.push(("STEP_CODING_AGENT_DIR", agent_str()));
    } else if agent != home.join(".stepcode").join("agent") {
        let cfg = nonempty_env("STEPCODE_CONFIG_DIR")
            .filter(|c| agent == home.join(c.trim_start_matches(['/', '\\'])).join("agent"));
        vars.push(match cfg {
            Some(c) => ("STEPCODE_CONFIG_DIR", c),
            None => ("STEP_CODING_AGENT_DIR", agent_str()),
        });
    }
    if let Some(dir) = nonempty_env("STEP_CODING_AGENT_SESSION_DIR") {
        vars.push(("STEP_CODING_AGENT_SESSION_DIR", dir));
    }
    Ok(Some(format_resume_command(bin, source, &vars)))
}

fn format_resume_command(bin: &Path, src: &str, vars: &[(&str, String)]) -> String {
    #[cfg(windows)]
    {
        let ps = |s: &str| format!("'{}'", s.replace('\'', "''"));
        let raw = bin.to_string_lossy();
        let clean = match raw.strip_prefix(r"\\?\UNC\") {
            Some(u) => format!(r"\\{u}"),
            None => raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string(),
        };
        let inv = format!("& {}", ps(&clean));
        let cmd = format!("{inv} --session {}", ps(src));
        if vars.is_empty() {
            return cmd;
        }
        let env: Vec<_> = vars
            .iter()
            .map(|(k, v)| format!("$env:{k}={}", ps(v)))
            .collect();
        format!("{}; {cmd}", env.join("; "))
    }
    #[cfg(not(windows))]
    {
        use crate::session_manager::terminal::shell_escape as esc;
        let inv = esc(&bin.to_string_lossy());
        let cmd = format!("{inv} --session {}", esc(src));
        if vars.is_empty() {
            return cmd;
        }
        let env: Vec<_> = vars
            .iter()
            .map(|(k, v)| format!("{k}={}", esc(v)))
            .collect();
        format!("{} {cmd}", env.join(" "))
    }
}

// <FILEBOX_SPECIFIC_CODE>
// Deleted upstream #[cfg(test)] block(s): 257 source lines of cc-switch test modules/helpers (test harness and Chinese test fixtures omitted).
// Full upstream source stays in the cc-switch reference repo for sync diffs.
// </FILEBOX_SPECIFIC_CODE>
