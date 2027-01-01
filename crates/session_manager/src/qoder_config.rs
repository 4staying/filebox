// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Qoder edition and directory compatibility.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QoderEdition {
    Global,
    Cn,
}

impl QoderEdition {
    pub const ALL: [QoderEdition; 2] = [QoderEdition::Global, QoderEdition::Cn];
}

pub fn data_dir(edition: QoderEdition) -> PathBuf {
    let (env_key, default_dir) = match edition {
        QoderEdition::Cn => ("QODERCN_CONFIG_DIR", ".qoder-cn"),
        QoderEdition::Global => ("QODER_CONFIG_DIR", ".qoder"),
    };
    crate::config::nonempty_env_path(env_key)
        .unwrap_or_else(|| crate::config::get_home_dir().join(default_dir))
}

pub fn cli_executable(edition: QoderEdition) -> &'static str {
    match edition {
        QoderEdition::Cn => "qoderclicn",
        QoderEdition::Global => "qodercli",
    }
}
// </FILEBOX_SPECIFIC_CODE>
