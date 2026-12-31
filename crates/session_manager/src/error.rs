// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); AppError compatible with crate::AppError.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::fmt;

#[derive(Debug)]
pub enum AppError {
    Config(String),
    Message(String),
    Io(std::io::Error),
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Config(msg) | Self::Message(msg) => write!(f, "{msg}"),
            Self::Io(err) => write!(f, "{err}"),
        }
    }
}
impl std::error::Error for AppError {}
impl AppError {
    pub fn io(path: impl AsRef<std::path::Path>, source: std::io::Error) -> Self {
        Self::Message(format!("{}: {source}", path.as_ref().display()))
    }
}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self { Self::Io(value) }
}
// </FILEBOX_SPECIFIC_CODE>
