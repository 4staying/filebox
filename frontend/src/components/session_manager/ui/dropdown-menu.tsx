// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); DropdownMenu primitives.
// Filebox custom UI primitive using theme.ts inline styles (no Radix, no Tailwind).
// <FILEBOX_SPECIFIC_CODE>
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { c, radius, shadow } from "../../../theme";
import { Check } from "../icons";

interface MenuContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerEl: HTMLSpanElement | null;
}
const MenuContext = createContext<MenuContextValue>({ open: false, setOpen: () => undefined, triggerEl: null });

export function DropdownMenu({ open: controlledOpen, onOpenChange, children }: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };
  return (
    <MenuContext.Provider value={{ open, setOpen, triggerEl: ref.current }}>
      <span ref={ref} style={{ position: "relative", display: "inline-flex" }}>{children}</span>
    </MenuContext.Provider>
  );
}

export function DropdownMenuTrigger({ children, asChild }: { children: ReactNode; asChild?: boolean }) {
  const ctx = useContext(MenuContext);
  void asChild;
  return (
    <span
      style={{ display: "inline-flex" }}
      onClick={(e) => {
        e.stopPropagation();
        ctx.setOpen(!ctx.open);
      }}
    >
      {children}
    </span>
  );
}

export function DropdownMenuContent({ children, align = "start", style }: {
  children: React.ReactNode;
  align?: "start" | "end";
  style?: CSSProperties;
  "aria-label"?: string;
}) {
  const ctx = useContext(MenuContext);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Portals do not follow the scrolling virtual row. Fit the menu to the
  // viewport and close it when its anchor moves or leaves the viewport.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!ctx.open || !panel || !ctx.triggerEl) return;
    const rect = ctx.triggerEl.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const x = align === "end" ? rect.right - width : rect.left;
    const y = rect.bottom + 4 + height <= window.innerHeight - 8
      ? rect.bottom + 4 : rect.top - height - 4;
    panel.style.left = Math.max(8, Math.min(x, window.innerWidth - width - 8)) + "px";
    panel.style.top = Math.max(8, y) + "px";
  }, [ctx.open, ctx.triggerEl, align]);

  useEffect(() => {
    if (!ctx.open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (panelRef.current?.contains(target)) return;
      if (ctx.triggerEl?.contains(target)) return;
      ctx.setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      ctx.setOpen(false);
      ctx.triggerEl?.querySelector("button")?.focus({ preventScroll: true });
    };
    const onMove = (e: Event) => {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      ctx.setOpen(false);
    };
    window.addEventListener("resize", onMove);
    document.addEventListener("scroll", onMove, true);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onMove);
      document.removeEventListener("scroll", onMove, true);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ctx.open, ctx.setOpen, ctx.triggerEl]);

  if (!ctx.open || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      style={{
        position: "fixed",
        maxHeight: "calc(100vh - 16px)",
        maxWidth: "calc(100vw - 16px)",
        overflowY: "auto",
        zIndex: 1500,
        minWidth: 180,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        padding: 4,
        background: c.surface,
        color: c.text,
        border: "1px solid " + c.border,
        borderRadius: radius.md,
        boxShadow: shadow.md,
        ...style,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  );
}

export function DropdownMenuItem({ children, onSelect, disabled, style, role, title, "aria-checked": ariaChecked }: {
  children: ReactNode;
  onSelect?: (event: Event) => void;
  disabled?: boolean;
  style?: CSSProperties;
  role?: string;
  "aria-checked"?: boolean;
  title?: string;
}) {
  const ctx = useContext(MenuContext);
  const [hover, setHover] = useState(false);
  const activate = () => {
    if (disabled) return;
    const evt = new Event("select", { cancelable: true });
    onSelect?.(evt);
    if (!evt.defaultPrevented) ctx.setOpen(false);
  };
  return (
    <div
      role={role ?? "menuitem"}
      aria-checked={ariaChecked}
      title={title}
      tabIndex={disabled ? -1 : 0}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={activate}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } }}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 7,
        padding: "5px 8px",
        borderRadius: radius.sm,
        fontSize: 12,
        color: c.text,
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.5 : 1,
        background: hover && !disabled ? c.bgMuted : "transparent",
        userSelect: "none",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DropdownMenuCheckboxItem({ checked, onCheckedChange, onSelect, children, style }: {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onSelect?: (event: Event) => void;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const ctx = useContext(MenuContext);
  const [hover, setHover] = useState(false);
  const activate = () => {
    const evt = new Event("select", { cancelable: true });
    onCheckedChange?.(!checked);
    onSelect?.(evt);
    if (!evt.defaultPrevented) ctx.setOpen(false);
  };
  return (
    <div
      role="menuitemcheckbox"
      aria-checked={Boolean(checked)}
      tabIndex={0}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={activate}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 7,
        padding: "5px 8px",
        borderRadius: radius.sm,
        fontSize: 12,
        color: c.text,
        cursor: "pointer",
        background: hover ? c.bgMuted : "transparent",
        ...style,
      }}
    >
      <span style={{ width: 14, display: "inline-flex", alignItems: "center" }}>
        {checked ? <Check style={{ width: 13, height: 13 }} /> : null}
      </span>
      {children}
    </div>
  );
}

export function DropdownMenuSeparator() {
  return <div role="separator" style={{ height: 1, background: c.border, margin: "3px 4px" }} />;
}

// </FILEBOX_SPECIFIC_CODE>
