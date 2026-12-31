// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src-tauri/src/session_manager/providers/qoder.rs
// Ported into filebox; local edits and deletions are delimited by <FILEBOX_SPECIFIC_CODE> and </FILEBOX_SPECIFIC_CODE> markers.
//! Qoder's committed transcript records use the same user/assistant/tool block
//! schema as Claude. Reuse its reader while keeping discovery and roots separate.
use super::{
    claude,
    utils::{FileParseCache, ScanStatus},
};
use crate::{
    app_config::AppType,
    qoder_config::{self, QoderEdition},
    session_manager::{SessionMessage, SessionMeta},
};
use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
};

static GLOBAL_CACHE: LazyLock<FileParseCache> = LazyLock::new(FileParseCache::new);
static CN_CACHE: LazyLock<FileParseCache> = LazyLock::new(FileParseCache::new);

/// 两个版本的会话都列出来，各自带着对应版本的恢复命令。
pub fn session_roots() -> Vec<PathBuf> {
    QoderEdition::ALL
        .into_iter()
        .map(|edition| qoder_config::data_dir(edition).join("projects"))
        .collect()
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut ScanStatus::default())
}

pub(crate) fn scan_sessions_with_status(status: &mut ScanStatus) -> Vec<SessionMeta> {
    let mut sessions = Vec::new();
    for edition in QoderEdition::ALL {
        let cache: &FileParseCache = match edition {
            QoderEdition::Cn => &CN_CACHE,
            QoderEdition::Global => &GLOBAL_CACHE,
        };
        let root = qoder_config::data_dir(edition).join("projects");
        sessions.extend(scan_root(edition, &root, cache, status));
    }
    sessions
}

fn scan_root(
    edition: QoderEdition,
    root: &Path,
    cache: &FileParseCache,
    status: &mut ScanStatus,
) -> Vec<SessionMeta> {
    let mut files = Vec::new();
    for project in status.entries(root) {
        let project = project.path();
        if !status.is_dir(&project) {
            continue;
        }
        // Subagents and session sidecars live one level deeper. They are not
        // standalone conversations and must not be listed a second time.
        for entry in status.entries(&project) {
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "jsonl")
                && entry.file_type().is_ok_and(|kind| kind.is_file())
            {
                files.push(path);
            }
        }
    }
    let mut sessions = cache.scan_with_status(files, claude::scan_session_file, status);
    for session in &mut sessions {
        session.provider_id = AppType::Qoder.as_str().into();
        session.resume_command = Some(resume_command(edition, &session.session_id));
    }
    sessions
}

fn resume_command(edition: QoderEdition, id: &str) -> String {
    let (variable, default_directory) = if edition == QoderEdition::Cn {
        ("QODERCN_CONFIG_DIR", ".qoder-cn")
    } else {
        ("QODER_CONFIG_DIR", ".qoder")
    };
    let directory = qoder_config::data_dir(edition);
    let command = qoder_config::cli_executable(edition);
    let quote = |text: &str| {
        if cfg!(windows) {
            format!("'{}'", text.replace('\'', "''"))
        } else {
            format!("'{}'", text.replace('\'', "'\"'\"'"))
        }
    };
    let command = format!("{command} --resume {}", quote(id));
    if directory == crate::config::get_home_dir().join(default_directory) {
        command
    } else if cfg!(windows) {
        format!(
            "$env:{variable}={}; {command}",
            quote(&directory.to_string_lossy())
        )
    } else {
        format!(
            "{variable}={} {command}",
            quote(&directory.to_string_lossy())
        )
    }
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let (_, path) = crate::session_manager::content::resolve_under_roots(
        AppType::Qoder.as_str(),
        path,
        &session_roots(),
    )?;
    claude::load_messages(&path)
}

// <FILEBOX_SPECIFIC_CODE>
// Deleted upstream #[cfg(test)] block(s): 42 source lines of cc-switch test modules/helpers (test harness and Chinese test fixtures omitted).
// Full upstream source stays in the cc-switch reference repo for sync diffs.
// </FILEBOX_SPECIFIC_CODE>
