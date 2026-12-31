// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Select primitives.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { createContext, useContext, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { c, radius, shadow } from "../../../theme";
import { ChevronDown } from "../icons";

interface SelectContextValue {
  value: string;
  onChange: (value: string) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  labels: Record<string, ReactNode>;
  register: (value: string, label: ReactNode) => void;
}

const SelectContext = createContext<SelectContextValue>({
  value: "",
  onChange: () => undefined,
  open: false,
  setOpen: () => undefined,
  labels: {},
  register: () => undefined,
});

export function Select<T extends string = string>({ value, defaultValue, onValueChange, children }: {
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  children: ReactNode;
}) {
  const [internal, setInternal] = useState(defaultValue ?? "");
  const current = value ?? internal;
  const [open, setOpen] = useState(false);
  const [labels, setLabels] = useState<Record<string, ReactNode>>({});
  const labelsRef = useRef(labels);
  labelsRef.current = labels;

  const register = (key: string, label: ReactNode) => {
    if (labelsRef.current[key] === label) return;
    labelsRef.current = { ...labelsRef.current, [key]: label };
    setLabels(labelsRef.current);
  };

  return (
    <SelectContext.Provider
      value={{
        value: current,
        onChange: (next) => { setInternal(next); onValueChange?.(next as T); setOpen(false); },
        open,
        setOpen,
        labels,
        register,
      }}
    >
      <div style={{ position: "relative", display: "inline-flex" }}>{children}</div>
    </SelectContext.Provider>
  );
}

export function SelectTrigger({ children, style, ...rest }: { children?: ReactNode; style?: CSSProperties; "aria-label"?: string }) {
  const ctx = useContext(SelectContext);
  return (
    <button
      type="button"
      aria-label={rest["aria-label"]}
      aria-expanded={ctx.open}
      onClick={() => ctx.setOpen(!ctx.open)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        height: 30,
        padding: "0 9px",
        border: "1px solid " + c.border,
        borderRadius: radius.sm,
        background: c.surface,
        color: c.text,
        fontSize: 12,
        cursor: "pointer",
        ...style,
      }}
    >
      {children}
      <ChevronDown style={{ width: 13, height: 13, color: c.textSecondary }} />
    </button>
  );
}

export function SelectValue() {
  const ctx = useContext(SelectContext);
  return <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ctx.labels[ctx.value] ?? ctx.value}</span>;
}

export function SelectContent({ children }: { children: ReactNode }) {
  const ctx = useContext(SelectContext);
  if (!ctx.open) return null;
  return (
    <div
      role="listbox"
      style={{
        position: "absolute",
        top: "calc(100% + 4px)",
        left: 0,
        zIndex: 1500,
        minWidth: "100%",
        display: "flex",
        flexDirection: "column",
        gap: 1,
        padding: 4,
        background: c.surface,
        border: "1px solid " + c.border,
        borderRadius: radius.md,
        boxShadow: shadow.md,
      }}
    >
      {children}
    </div>
  );
}

export function SelectItem({ value, children }: { value: string; children: ReactNode }) {
  const ctx = useContext(SelectContext);
  ctx.register(value, children);
  const active = ctx.value === value;
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      onClick={() => ctx.onChange(value)}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "5px 8px",
        border: "none",
        borderRadius: radius.sm,
        background: active ? c.bgMuted : "transparent",
        color: c.text,
        fontSize: 12,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      {children}
    </button>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
