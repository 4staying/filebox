// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); lightweight inline-style toast notifications replacing cc-switch toast store.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { c, radius, shadow } from "../../../theme";

function show(message: unknown, tone: "success" | "error" | "info", options?: { description?: string }) {
  const text = (typeof message === "string" ? message : String(message ?? "")) + (options?.description ? "\n" + options.description : "");
  if (typeof document === "undefined") return;
  const hostId = "filebox-session-toast-host";
  let host = document.getElementById(hostId);
  if (!host) {
    host = document.createElement("div");
    host.id = hostId;
    host.style.cssText = "position:fixed;bottom:18px;right:18px;zIndex:2200;display:flex;flex-direction:column;gap:6px;pointer-events:none;max-width:min(92vw,420px);";
    document.body.appendChild(host);
  }
  const item = document.createElement("div");
  const borderColor = tone === "error" ? c.danger : tone === "success" ? c.success : c.accent;
  item.style.cssText = [
    "pointer-events:auto",
    "background:" + c.surface,
    "color:" + c.text,
    "border:1px solid " + borderColor,
    "border-radius:" + radius.sm + "px",
    "box-shadow:" + shadow.md,
    "padding:8px 11px",
    "font:12px/1.4 " + "sans-serif",
  ].join(";");
  item.textContent = text;
  host.appendChild(item);
  window.setTimeout(() => { item.remove(); }, 3800);
}

export const toast = {
  success: (message: unknown, options?: { description?: string }) => show(message, "success", options),
  error: (message: unknown, options?: { description?: string }) => show(message, "error", options),
  info: (message: unknown, options?: { description?: string }) => show(message, "info", options),
  warning: (message: unknown, options?: { description?: string }) => show(message, "info", options),
};
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
