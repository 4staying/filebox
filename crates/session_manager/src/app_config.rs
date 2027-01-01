// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); minimal AppType compatible with crate::app_config::AppType.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
use std::str::FromStr;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AppType {
    Claude, ClaudeDesktop, Codex, Gemini, GrokBuild, OpenCode, OpenClaw, Hermes,
    Pi, Omp, StepCode, Mcode, Copilot, Qoder, Kimi, Dsh, Agy, WorkBuddy, Codebuddy, ZCode,
}
impl AppType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Claude => "claude", Self::ClaudeDesktop => "claude-desktop", Self::Codex => "codex",
            Self::Gemini => "gemini", Self::GrokBuild => "grokbuild", Self::OpenCode => "opencode",
            Self::OpenClaw => "openclaw", Self::Hermes => "hermes", Self::Pi => "pi", Self::Omp => "omp",
            Self::StepCode => "stepcode", Self::Mcode => "mcode", Self::Copilot => "copilot",
            Self::Qoder => "qoder", Self::Kimi => "kimi", Self::Dsh => "dsh", Self::Agy => "agy",
            Self::WorkBuddy => "workbuddy", Self::Codebuddy => "codebuddy", Self::ZCode => "zcode",
        }
    }
}
impl FromStr for AppType {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        const ALL: &[AppType] = &[
            AppType::Claude, AppType::ClaudeDesktop, AppType::Codex, AppType::Gemini, AppType::GrokBuild,
            AppType::OpenCode, AppType::OpenClaw, AppType::Hermes, AppType::Pi, AppType::Omp,
            AppType::StepCode, AppType::Mcode, AppType::Copilot, AppType::Qoder, AppType::Kimi,
            AppType::Dsh, AppType::Agy, AppType::WorkBuddy, AppType::Codebuddy, AppType::ZCode,
        ];
        ALL.iter().copied().find(|a| a.as_str() == s).ok_or_else(|| format!("Unknown session provider: {s}"))
    }
}
// </FILEBOX_SPECIFIC_CODE>
