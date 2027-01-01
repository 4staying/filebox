// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); AppGlyph and APP_DISPLAY_NAME replacements.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
import { useId, type CSSProperties } from "react";
import { c } from "../../../theme";
import { appMarks } from "./appMarks";
import { isSessionAppId } from "../utils";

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

export function AppGlyph({ app, size = 16, style }: {
  app: string;
  size?: number;
  badgeClassName?: string;
  style?: CSSProperties;
}) {
  const id = useId();
  const provider = app === "claude-desktop" ? "claude" : app;
  const mark = isSessionAppId(provider) ? appMarks[provider] : null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-app-glyph={app}
      fill="currentColor"
      fillRule="evenodd"
      style={{ display: "inline-block", flexShrink: 0, color: c.text, ...style }}
    >
      {typeof mark === "function" ? mark(id) : mark ?? (
        <text x="8" y="12" textAnchor="middle" fontSize="12" fontWeight="600">
          {Array.from(app.trim())[0]?.toUpperCase() || "?"}
        </text>
      )}
      {provider === "claude" && (
        <g stroke={c.text} strokeWidth="1.1" strokeLinejoin="round" strokeLinecap="round">
          <rect x="8" y="9" width="8" height="7" rx="1" stroke="none" fill={c.surface} />
          {app === "claude-desktop"
            ? <path fill="none" d="M9 10h6v4H9zM12 14v1.5M10 15.5h4" />
            : <path fill="none" d="m9.5 10.5 2 2-2 2M12.5 14.5H15" />}
        </g>
      )}
    </svg>
  );
}
// </FILEBOX_SPECIFIC_CODE>
