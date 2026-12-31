// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); SegmentedControl primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { CSSProperties, ReactNode } from "react";
import { c, radius, shadow } from "../../../theme";

export function SegmentedControl<T extends string>({ items, value, onValueChange, size, style, ...rest }: {
  items: readonly { value: T; label: ReactNode }[];
  value: T;
  onValueChange: (value: T) => void;
  size?: "sm" | "regular";
  style?: CSSProperties;
  "aria-label"?: string;
}) {
  return (
    <div
      role="group"
      aria-label={rest["aria-label"]}
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: 2,
        gap: 2,
        background: c.bgMuted,
        border: "1px solid " + c.border,
        borderRadius: radius.md,
        ...style,
      }}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            onClick={() => onValueChange(item.value)}
            style={{
              height: size === "sm" ? 24 : 27,
              padding: size === "sm" ? "0 8px" : "0 10px",
              border: "1px solid " + (active ? c.border : "transparent"),
              borderRadius: radius.sm,
              background: active ? c.surface : "transparent",
              color: active ? c.text : c.textSecondary,
              fontSize: 12,
              fontWeight: active ? 500 : 400,
              boxShadow: active ? shadow.xs : "none",
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
