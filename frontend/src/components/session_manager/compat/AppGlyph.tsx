// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); AppGlyph and APP_DISPLAY_NAME replacements.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { CSSProperties } from "react";
import { c, fileType } from "../../../theme";

export const APP_DISPLAY_NAME: Record<string, string> = {
  claude: "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  gemini: "Gemini CLI",
  grokbuild: "Grok Build",
  opencode: "OpenCode",
  openclaw: "OpenClaw",
  hermes: "Hermes",
  pi: "Pi",
  omp: "Oh My Pi",
  stepcode: "Step Code",
  mcode: "MiniMax Code",
  copilot: "GitHub Copilot",
  qoder: "Qoder",
  kimi: "Kimi Code",
  dsh: "DeepSeek Harness",
  agy: "Antigravity",
  workbuddy: "WorkBuddy",
  codebuddy: "CodeBuddy",
  zcode: "ZCode",
};

const palette = [c.accent, fileType.python, fileType.data, fileType.image, fileType.doc, fileType.sheet];

export function AppGlyph({ app, size = 16, style }: {
  app: string;
  size?: number;
  badgeClassName?: string;
  style?: CSSProperties;
}) {
  let hash = 0;
  for (let i = 0; i < app.length; i++) hash = (hash * 31 + app.charCodeAt(i)) >>> 0;
  const color = palette[hash % palette.length] ?? c.accent;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ display: "inline-block", flexShrink: 0, ...style }}
    >
      <rect x="0.5" y="0.5" width="15" height="15" rx="3.5" fill={color} />
      <circle cx="8" cy="8" r="3" fill="none" stroke={c.onAccent} strokeWidth="1.4" />
    </svg>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
