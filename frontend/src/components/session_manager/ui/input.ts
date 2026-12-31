// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); field style tokens.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { CSSProperties } from "react";
import { c, font, radius } from "../../../theme";

export const fieldClass: CSSProperties = {
  height: 28,
  width: "100%",
  boxSizing: "border-box",
  padding: "0 8px",
  border: "1px solid " + c.border,
  borderRadius: radius.sm,
  background: c.surface,
  color: c.text,
  fontSize: 12,
  fontFamily: font.sans,
  outline: "none",
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
