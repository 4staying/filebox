// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Inline-style helpers used by className codemod.
// Filebox custom module (no Tauri, no third-party client).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { CSSProperties } from "react";

export function mergeStyles(...parts: Array<CSSProperties | undefined>): CSSProperties {
  return Object.assign({}, ...parts.filter(Boolean));
}

export function hiddenStyle(style: CSSProperties, hidden: boolean | undefined): CSSProperties {
  return hidden ? { ...style, display: "none" } : style;
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
