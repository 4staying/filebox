// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Oh My Pi agent and data directory compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;
use crate::error::AppError;

pub fn get_omp_active_profile() -> Result<Option<String>, AppError> {
    let raw = std::env::var_os("OMP_PROFILE").or_else(|| std::env::var_os("PI_PROFILE"));
    let name = raw.map(|v| v.to_string_lossy().trim().to_string()).unwrap_or_default();
    if name.is_empty() || name == "default" {
        Ok(None)
    } else {
        Ok(Some(name))
    }
}

fn native_agent_dir(profile: Option<&str>) -> PathBuf {
    let home = crate::config::get_home_dir();
    let config_dir = std::env::var("PI_CONFIG_DIR").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| ".omp".to_string());
    let root = home.join(config_dir.trim_start_matches('/').trim_start_matches('\\'));
    if let Some(p) = profile {
        return root.join("profiles").join(p).join("agent");
    }
    if let Some(dir) = crate::config::nonempty_env_path("PI_CODING_AGENT_DIR") {
        return dir;
    }
    root.join("agent")
}

pub fn get_omp_native_agent_dir() -> Result<PathBuf, AppError> {
    Ok(native_agent_dir(get_omp_active_profile()?.as_deref()))
}

pub fn get_omp_agent_dir() -> Result<PathBuf, AppError> {
    if let Some(dir) = crate::settings::get_override_dir(&crate::app_config::AppType::Omp) {
        return Ok(dir);
    }
    get_omp_native_agent_dir()
}

pub fn get_omp_data_dir() -> Result<PathBuf, AppError> {
    let agent = get_omp_agent_dir()?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let profile = get_omp_active_profile()?;
        let default_agent = native_agent_dir(profile.as_deref());
        if agent == default_agent {
            if let Some(xdg) = crate::config::nonempty_env_path("XDG_DATA_HOME") {
                let mut root = xdg.join("omp");
                if let Some(p) = profile {
                    root = root.join("profiles").join(p);
                }
                if root.exists() {
                    return Ok(root);
                }
            }
        }
    }
    Ok(agent)
}
// </FILEBOX_SPECIFIC_CODE>
