// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Button primitive.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useState, type ButtonHTMLAttributes, type CSSProperties } from "react";
import { c, radius, shadow } from "../../../theme";

export type ButtonVariant = "neutral" | "destructive" | "quiet" | "solid";
export type ButtonSize = "regular" | "compact" | "icon-compact";

export function Button({
  variant = "neutral",
  size = "regular",
  style,
  children,
  disabled,
  onMouseEnter,
  onMouseLeave,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  style?: CSSProperties;
}) {
  const [hovered, setHovered] = useState(false);
  const variantStyles: Record<ButtonVariant, CSSProperties> = {
    solid: { background: hovered && !disabled ? c.accentHover : c.accent, color: c.onAccent, borderColor: c.accent },
    neutral: { background: hovered && !disabled ? c.bgMuted : c.surface, color: c.text, borderColor: c.border, boxShadow: shadow.xs },
    quiet: { background: hovered && !disabled ? c.bgMuted : "transparent", color: c.textSecondary },
    destructive: { background: hovered && !disabled ? c.dangerBg : c.dangerBg, color: c.danger, borderColor: c.danger },
  };
  const sizeStyles: Record<ButtonSize, CSSProperties> = {
    regular: { height: 30, padding: "0 11px" },
    compact: { height: 26, padding: "0 9px", fontSize: 12 },
    "icon-compact": { height: 28, width: 28, padding: 0 },
  };
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseEnter={(e) => { setHovered(true); onMouseEnter?.(e); }}
      onMouseLeave={(e) => { setHovered(false); onMouseLeave?.(e); }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        borderRadius: radius.sm,
        border: "1px solid transparent",
        fontSize: 12,
        fontWeight: 500,
        cursor: disabled ? "default" : "pointer",
        whiteSpace: "nowrap",
        opacity: disabled ? 0.5 : 1,
        ...variantStyles[variant],
        ...sizeStyles[size],
        ...style,
      }}
      {...rest}
    >
      {children}
    </button>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
