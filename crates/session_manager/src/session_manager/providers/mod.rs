// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src-tauri/src/session_manager/providers/mod.rs
// Ported into filebox; local edits and deletions are delimited by <FILEBOX_SPECIFIC_CODE> and </FILEBOX_SPECIFIC_CODE> markers.
pub mod agy;
mod blocks;
pub mod claude;
pub mod codex;
mod codex_items;
pub mod copilot;
pub mod gemini;
pub mod grokbuild;
pub mod hermes;
pub mod omp;
pub mod openclaw;
pub mod opencode;
mod opencode_blocks;
pub mod pi;
mod pi_blocks;
pub mod stepcode;
// <FILEBOX_SPECIFIC_CODE>
pub mod utils;
// </FILEBOX_SPECIFIC_CODE>

pub mod codebuddy;
pub mod dsh;
pub mod kimi;
pub mod mcode;
pub mod qoder;
pub mod workbuddy;
pub mod zcode;
