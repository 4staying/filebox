// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); AppPageHeader inline-style replacement.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { CSSProperties, ReactNode } from "react";
import { c, font } from "../../../theme";

export function AppPageHeader({ icon, title, titleExtra, actions, leading, style }: {
  icon?: ReactNode;
  title: ReactNode;
  titleExtra?: ReactNode;
  actions?: ReactNode;
  leading?: ReactNode;
  variant?: "app" | string;
  truncateTitle?: boolean;
  style?: CSSProperties;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        minHeight: 48,
        padding: "8px 14px",
        borderBottom: "1px solid " + c.border,
        background: c.surface,
        fontFamily: font.sans,
        ...style,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
        {leading ? <div style={{ display: "inline-flex", alignItems: "center" }}>{leading}</div> : null}
        {icon ? <span style={{ display: "inline-flex", color: c.textSecondary }}>{icon}</span> : null}
        <div style={{ fontSize: 14, fontWeight: 600, color: c.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
          {title}
        </div>
        {titleExtra ? <div style={{ display: "inline-flex", alignItems: "center" }}>{titleExtra}</div> : null}
      </div>
      {actions ? <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>{actions}</div> : null}
    </div>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
