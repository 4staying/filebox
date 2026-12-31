// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Checkbox primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { ButtonHTMLAttributes, CSSProperties } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { c } from "../../../theme";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { Check } from "../icons";

export function Checkbox({
  checked,
  onCheckedChange,
  disabled,
  style,
  onClick,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> & {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  style?: CSSProperties;
}) {
  const ariaDisabled = rest["aria-disabled"] === true || rest["aria-disabled"] === "true";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={Boolean(checked)}
      disabled={disabled}
      id={rest.id}
      tabIndex={rest.tabIndex}
      aria-label={rest["aria-label"]}
      aria-describedby={rest["aria-describedby"]}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 15,
        height: 15,
        padding: 0,
        borderRadius: 4,
        border: "1px solid " + (checked ? c.accent : c.border),
        background: checked ? c.accent : c.surface,
        color: c.onAccent,
        cursor: disabled || ariaDisabled ? "default" : "pointer",
        ...style,
      }}
      onClick={(e) => {
        onClick?.(e);
        if (disabled || ariaDisabled) return;
        onCheckedChange?.(!checked);
      }}
    >
      {checked ? <Check style={{ width: 11, height: 11 }} strokeWidth={2.5} /> : null}
    </button>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
