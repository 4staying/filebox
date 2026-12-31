// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Dialog primitives.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { c, radius, shadow } from "../../../theme";
import { X } from "../icons";

interface DialogContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
}
const DialogContext = createContext<DialogContextValue>({ open: false, setOpen: () => undefined });

export function Dialog({ open, defaultOpen, onOpenChange, children }: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen ?? false);
  const currentOpen = open ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };
  return <DialogContext.Provider value={{ open: currentOpen, setOpen }}>{children}</DialogContext.Provider>;
}

export function DialogContent({
  children,
  style,
  zIndex,
  onInteractOutside,
  role,
}: {
  children: ReactNode;
  style?: CSSProperties;
  zIndex?: "alert" | "top" | number;
  onInteractOutside?: (event: Event) => void;
  role?: string;
}) {
  const ctx = useContext(DialogContext);
  const z = zIndex === "alert" ? 1400 : zIndex === "top" ? 1300 : typeof zIndex === "number" ? zIndex : 1200;

  useEffect(() => {
    if (!ctx.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") ctx.setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ctx.open, ctx.setOpen]);

  if (!ctx.open || typeof document === "undefined") return null;
  return createPortal(
    <div
      style={{ position: "fixed", inset: 0, background: c.bgOverlay, zIndex: z, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (onInteractOutside) {
          const evt = new Event("interactoutside", { cancelable: true });
          onInteractOutside(evt);
          if (evt.defaultPrevented) return;
        }
        ctx.setOpen(false);
      }}
    >
      <div
        role={role ?? "dialog"}
        style={{
          background: c.surface,
          color: c.text,
          border: "1px solid " + c.border,
          borderRadius: radius.lg,
          boxShadow: shadow.lg,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          padding: 18,
          maxWidth: "min(92vw, 1280px)",
          maxHeight: "88vh",
          overflow: "auto",
          ...style,
        }}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}

export function DialogTitle({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: c.text, ...style }}>{children}</h2>;
}

export function DialogDescription({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <p style={{ margin: 0, fontSize: 12, color: c.textSecondary, ...style }}>{children}</p>;
}

export function DialogClose({ children, asChild }: { children?: ReactNode; asChild?: boolean }) {
  const ctx = useContext(DialogContext);
  if (asChild && children) {
    return <span onClick={() => ctx.setOpen(false)} style={{ display: "inline-flex" }}>{children}</span>;
  }
  return (
    <button type="button" aria-label="Close" onClick={() => ctx.setOpen(false)} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 24, height: 24, padding: 0, border: "none", background: "transparent", color: c.textSecondary, cursor: "pointer" }}>
      {children ?? <X style={{ width: 14, height: 14 }} />}
    </button>
  );
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
