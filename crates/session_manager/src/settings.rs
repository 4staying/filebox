// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); settings compatibility backed by filebox storage settings.json.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::collections::BTreeMap;
use std::path::PathBuf;
use crate::{app_config::AppType, error::AppError};

#[derive(Debug, Clone, Default)]
pub struct AppSettings {
    pub session_content_search_enabled: bool,
    pub provider_config_dirs: BTreeMap<String, String>,
}

pub fn get_settings() -> AppSettings {
    let s = crate::storage::global_storage().load_settings();
    AppSettings {
        session_content_search_enabled: s.session_content_search_enabled,
        provider_config_dirs: s.provider_config_dirs,
    }
}

pub fn get_override_dir(app: &AppType) -> Option<PathBuf> {
    let map = crate::storage::global_storage().load_settings().provider_config_dirs;
    map.get(app.as_str())
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

pub fn set_session_content_search_enabled(enabled: bool) -> Result<(), AppError> {
    let storage = crate::storage::global_storage();
    let mut s = storage.try_load_settings()?;
    s.session_content_search_enabled = enabled;
    storage.save_settings(&s)
}
// </FILEBOX_SPECIFIC_CODE>
