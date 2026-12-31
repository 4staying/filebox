// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); HoverTip primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useState, type ReactNode } from "react";
import { c, radius, shadow } from "../../../theme";

export function HoverTip({ content, children }: { content: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const text = typeof content === "string" ? content : undefined;
  return (
    <span
      style={{ position: "relative", display: "inline-flex" }}
      title={text}
      onMouseEnter={() => { if (!text) setOpen(true); }}
      onMouseLeave={() => setOpen(false)}
    >
      {children}
      {open && !text ? (
        <div
          role="tooltip"
          style={{
            position: "absolute",
            top: "calc(100% + 5px)",
            left: 0,
            zIndex: 1700,
            padding: "5px 8px",
            background: c.surface,
            color: c.text,
            border: "1px solid " + c.border,
            borderRadius: radius.sm,
            boxShadow: shadow.md,
            fontSize: 11,
            whiteSpace: "normal",
            width: "max-content",
            maxWidth: 320,
            pointerEvents: "none",
          }}
        >
          {content}
        </div>
      ) : null}
    </span>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
