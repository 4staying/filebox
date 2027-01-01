// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); feature gate compatibility (sessions enabled by default).
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use crate::{app_config::AppType, error::AppError};
pub enum Feature { Sessions }
impl Feature {
    pub fn enabled_for(&self, _app: &AppType) -> bool { true }
    pub fn require_for(&self, _app: &AppType) -> Result<(), AppError> { Ok(()) }
}
// </FILEBOX_SPECIFIC_CODE>
