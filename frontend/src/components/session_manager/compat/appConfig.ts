// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); app visibility defaults replacing cc-switch provider settings visibility.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// cc-switch app-management settings are not used; all session providers are visible unless hidden by caller props.
const KNOWN_VISIBLE: Record<string, boolean> = {
  claude: true, "claude-desktop": true, codex: true, gemini: true, grokbuild: true, opencode: true,
  openclaw: true, hermes: true, pi: true, omp: true, stepcode: true, mcode: true, copilot: true,
  qoder: true, kimi: true, dsh: true, agy: true, workbuddy: true, codebuddy: true, zcode: true,
};
export function isAppManaged(_settings: unknown, _app: string): boolean {
  return true;
}
export function resolveVisibleApps(_settings: unknown): Record<string, boolean> {
  return KNOWN_VISIBLE;
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
