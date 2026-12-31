// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); browser platform detection replacing Tauri platform helpers.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
function ua(): string {
  return typeof navigator === "undefined" ? "" : (navigator.userAgent || "") + " " + (navigator.platform || "");
}
export const isMac = (): boolean => /Mac|iPhone|iPad|iPod/i.test(ua());
export const isWindows = (): boolean => /Windows/i.test(ua());
export const DRAG_REGION_ATTR: Record<string, string> = { "data-filebox-region": "header" };
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
