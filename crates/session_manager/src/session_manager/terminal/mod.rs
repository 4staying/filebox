// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src-tauri/src/session_manager/terminal/mod.rs
// Ported into filebox; local edits and deletions are delimited by <FILEBOX_SPECIFIC_CODE> and </FILEBOX_SPECIFIC_CODE> markers.
// <FILEBOX_SPECIFIC_CODE>
// Deleted cc-switch terminal launching implementation from this module:
// removed launch_terminal (Windows/macOS/Linux), shell command builders, AppleScript escaping,
// oxideterm launch helpers, shell-profile lookup usage, crate::launch_windows_session_command bridge,
// and all terminal unit tests. Filebox never executes a resume command on the Agent.
// Retained below ONLY: pure shell_escape string quoting used by providers for resumeCommand metadata.
#[cfg(not(target_os = "windows"))]
pub(crate) fn shell_escape(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}
#[cfg(target_os = "windows")]
pub(crate) fn shell_escape(value: &str) -> String {
    let mut quoted = String::from("'");
    for ch in value.chars() {
        if matches!(ch, '\'' | '\u{2018}'..='\u{201B}') {
            quoted.push(ch);
        }
        quoted.push(ch);
    }
    quoted.push('\'');
    quoted
}
// </FILEBOX_SPECIFIC_CODE>
