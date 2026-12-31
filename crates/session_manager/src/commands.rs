// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); pure PATH lookup replacement for step binary metadata.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
use std::path::PathBuf;
// <FILEBOX_SPECIFIC_CODE>
// Replaces cc-switch commands::resolve_verified_step_binary (which invoked tool signature discovery).
// Only locates an executable named `step` on PATH for resumeCommand display metadata; never executes it.
pub fn resolve_verified_step_binary() -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let name = if cfg!(windows) { "step.exe" } else { "step" };
        let candidate = dir.join(name);
        if candidate.is_file() { return Some(candidate); }
    }
    None
}
// </FILEBOX_SPECIFIC_CODE>
