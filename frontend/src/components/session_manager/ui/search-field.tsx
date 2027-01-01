// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); SearchField primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
import { forwardRef, type CSSProperties } from "react";
import { c } from "../../../theme";
import { fieldClass } from "./input";
import { Search, X, Loader2 } from "../icons";

export const SearchField = forwardRef<HTMLInputElement, {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  busy?: boolean;
  clearLabel?: string;
  autoComplete?: string;
  style?: CSSProperties;
  "aria-label"?: string;
}>(function SearchField({ id, value, onValueChange, placeholder, busy, clearLabel, autoComplete, style, ...rest }, ref) {
  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", ...style }}>
      <span style={{ position: "absolute", left: 8, color: c.textMuted, display: "inline-flex", pointerEvents: "none" }}>
        <Search style={{ width: 14, height: 14 }} />
      </span>
      <input
        id={id}
        ref={ref}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        aria-label={rest["aria-label"]}
        style={{ ...fieldClass, paddingLeft: 28, paddingRight: value || busy ? 26 : 8 }}
      />
      {busy ? (
        <Loader2 style={{ position: "absolute", right: 8, width: 13, height: 13, color: c.textSecondary, flexShrink: 0, animation: "spin 0.9s linear infinite" }} />
      ) : value ? (
        <button
          type="button"
          aria-label={clearLabel ?? "Clear search"}
          onClick={() => onValueChange("")}
          style={{ position: "absolute", right: 5, display: "inline-flex", padding: 2, border: "none", background: "transparent", color: c.textSecondary, cursor: "pointer" }}
        >
          <X style={{ width: 12, height: 12 }} />
        </button>
      ) : null}
    </div>
  );
});
// </FILEBOX_SPECIFIC_CODE>
