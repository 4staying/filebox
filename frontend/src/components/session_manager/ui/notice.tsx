// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Notice primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { CSSProperties, ReactNode } from "react";
import { c, radius } from "../../../theme";

export function Notice({ tone = "warning", title, actions, children, style }: {
  tone?: "warning" | "danger" | "info";
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  style?: CSSProperties;
}) {
  const accent = tone === "danger" ? c.danger : tone === "warning" ? c.warning : c.accent;
  const bg = tone === "danger" ? c.dangerBg : tone === "warning" ? c.warningBg : c.accentBg;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      style={{
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: 10,
        padding: "8px 11px",
        border: "1px solid " + accent,
        borderRadius: radius.sm,
        background: bg,
        color: c.text,
        fontSize: 12,
        ...style,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0, flex: 1 }}>
        {title ? <div style={{ fontWeight: 500 }}>{title}</div> : null}
        {children ? <div style={{ color: c.textSecondary }}>{children}</div> : null}
      </div>
      {actions ? <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>{actions}</div> : null}
    </div>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
