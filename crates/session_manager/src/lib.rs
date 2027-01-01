// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); custom crate root wiring.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
#![allow(dead_code)]
pub mod storage;
pub mod service;
pub mod session_manager;
pub mod codex_rollout_file;
pub mod codex_state_db;
pub mod kimi_session;
pub mod app_config;
pub mod commands;
pub mod config;
pub mod error;
pub mod scope;
pub mod settings;
pub mod sync_utils;
pub mod agy_config;
pub mod codebuddy_config;
pub mod codex_config;
pub mod copilot_config;
pub mod dsh_config;
pub mod gemini_config;
pub mod grok_config;
pub mod hermes_config;
pub mod kimi_config;
pub mod mcode_config;
pub mod omp_config;
pub mod opencode_config;
pub mod openclaw_config;
pub mod pi_config;
pub mod qoder_config;
pub mod stepcode_config;
pub mod workbuddy_config;
pub mod zcode_config;
pub mod services;
pub use error::AppError;
pub use service::SessionManagerService;
pub use storage::SessionManagerStorage;
pub mod fs_probe;
pub mod governor;
pub mod catalog;
pub mod filebox_hooks;
pub mod scheduler;
// </FILEBOX_SPECIFIC_CODE>
