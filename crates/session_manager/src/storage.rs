// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox storage replacing ~/.cc-switch and cc settings.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
// Storage lives under filebox Agent data_dir/session_manager/, matching crates/agent/src/config.rs data_dir rules.
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Instant;
use serde::{Deserialize, Serialize};
use crate::error::AppError;

pub const MODULE_DIR_NAME: &str = "session_manager";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedSessionSettings {
    #[serde(default)]
    pub session_content_search_enabled: bool,
    #[serde(default)]
    pub provider_config_dirs: BTreeMap<String, String>,
}

fn settings_cache() -> &'static Mutex<Option<(PathBuf, Instant, PersistedSessionSettings)>> {
    static CACHE: OnceLock<Mutex<Option<(PathBuf, Instant, PersistedSessionSettings)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

#[derive(Debug)]
pub struct SessionManagerStorage {
    data_dir: PathBuf,
    root_dir: PathBuf,
}

impl SessionManagerStorage {
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        let data_dir = data_dir.into();
        let root_dir = data_dir.join(MODULE_DIR_NAME);
        Self { data_dir, root_dir }
    }

    pub fn from_env() -> Self {
        let data_dir = std::env::var_os("FILEBOX_AGENT_DATA_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("filebox"));
        Self::new(data_dir)
    }

    pub fn data_dir(&self) -> &Path { &self.data_dir }
    pub fn root_dir(&self) -> &Path { &self.root_dir }

    /// Directory for SQLite cache databases. Honors FILEBOX_SESSION_CACHE_DIR (and
    /// FILEBOX_AGENT_SESSION_CACHE_DIR) so HPC nodes can place caches on node-local disk.
    pub fn cache_dir(&self) -> PathBuf {
        for key in ["FILEBOX_SESSION_CACHE_DIR", "FILEBOX_AGENT_SESSION_CACHE_DIR"] {
            if let Some(dir) = std::env::var_os(key).filter(|v| !v.is_empty()) {
                let p = PathBuf::from(dir);
                if !p.as_os_str().is_empty() { return p; }
            }
        }
        self.root_dir.clone()
    }

    pub fn ensure_cache_dir(&self) -> Result<PathBuf, AppError> {
        let dir = self.cache_dir();
        crate::fs_probe::create_private_dir(&dir).map_err(AppError::Io)?;
        Ok(dir)
    }

    pub fn ensure_root_dir(&self) -> Result<&Path, AppError> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&self.root_dir)?;
        Ok(&self.root_dir)
    }

    pub fn index_path(&self) -> PathBuf { self.cache_dir().join("session-index.db") }
    pub fn catalog_path(&self) -> PathBuf { self.cache_dir().join("session-catalog.db") }
    pub fn settings_path(&self) -> PathBuf { self.root_dir.join("settings.json") }

    pub fn load_settings(&self) -> PersistedSessionSettings {
        let path = self.settings_path();
        {
            let cache = settings_cache().lock().unwrap_or_else(|e| e.into_inner());
            if let Some((cached_path, at, settings)) = cache.as_ref() {
                if *cached_path == path && at.elapsed().as_secs() < 2 {
                    return settings.clone();
                }
            }
        }
        let loaded = self.try_load_settings().unwrap_or_default();
        *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) = Some((path, Instant::now(), loaded.clone()));
        loaded
    }

    // Discovery may fall back to defaults, but a failed read must never
    // authorize replacing the user's existing provider directory settings.
    pub fn try_load_settings(&self) -> Result<PersistedSessionSettings, AppError> {
        match fs::read(self.settings_path()) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| AppError::Config(format!("Invalid session settings: {e}"))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(e.into()),
        }
    }

    pub fn save_settings(&self, settings: &PersistedSessionSettings) -> Result<(), AppError> {
        self.ensure_root_dir()?;
        let bytes = serde_json::to_vec_pretty(settings)
            .map_err(|e| AppError::Message(format!("Failed to serialize settings: {e}")))?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.root_dir).map_err(AppError::Io)?;
        tmp.write_all(&bytes).map_err(AppError::Io)?;
        tmp.as_file().sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o600))?;
        }
        tmp.persist(self.settings_path()).map_err(|e| AppError::Io(e.error))?;
        *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(())
    }
}

static GLOBAL: OnceLock<RwLock<Arc<SessionManagerStorage>>> = OnceLock::new();

pub fn global_storage() -> Arc<SessionManagerStorage> {
    let lock = GLOBAL.get_or_init(|| RwLock::new(Arc::new(SessionManagerStorage::from_env())));
    lock.read().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn set_global_storage(storage: SessionManagerStorage) {
    let arc = Arc::new(storage);
    let lock = GLOBAL.get_or_init(|| RwLock::new(arc.clone()));
    *lock.write().unwrap_or_else(|e| e.into_inner()) = arc;
}
// </FILEBOX_SPECIFIC_CODE>
