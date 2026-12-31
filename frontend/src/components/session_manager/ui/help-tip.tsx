// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); HelpTip primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useState, type ReactNode } from "react";
import { c, radius, shadow } from "../../../theme";

export function HelpTip({ title, children }: { title?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      style={{ position: "relative", display: "inline-flex" }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={typeof title === "string" ? title : "Help"}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 17,
          height: 17,
          padding: 0,
          border: "1px solid " + c.border,
          borderRadius: 999,
          background: c.surface,
          color: c.textSecondary,
          fontSize: 10,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        ?
      </button>
      {open ? (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            left: 0,
            zIndex: 1600,
            width: 330,
            maxWidth: "80vw",
            padding: "10px 12px",
            background: c.surface,
            color: c.text,
            border: "1px solid " + c.border,
            borderRadius: radius.md,
            boxShadow: shadow.md,
            fontSize: 12,
            lineHeight: 1.5,
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          {title ? <div style={{ fontWeight: 600 }}>{title}</div> : null}
          <div style={{ color: c.textSecondary }}>{children}</div>
        </div>
      ) : null}
    </span>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
