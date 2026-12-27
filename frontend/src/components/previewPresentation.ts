import { c, radius, font, shadow } from '../theme';

// ── byte formatting ───────────────────────────────────────────────────────

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = units[0];
  for (const next of units.slice(1)) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

// ── wrap preference ───────────────────────────────────────────────────────
// Module-level mutable so it persists across file switches (PreviewPane
// remounts with a new key when the user picks a different file).

export let wrapPref = true;

export function setWrapPref(v: boolean) {
  wrapPref = v;
}

export function previewLoadingMessage(
  retrying: boolean,
  fallback = 'Loading file...',
  progress?: { received: number; total?: number | null } | null,
  slow = false,
): string {
  if (retrying) return 'Connection interrupted, retrying…';
  const bytes = progress && progress.received > 0
    ? formatBytes(progress.received)
    : null;
  if (slow) {
    return bytes
      ? `${fallback} — still loading (${bytes}${progress?.total ? ` / ${formatBytes(progress.total)}` : ''}); the agent may be slow or reconnecting…`
      : `${fallback} — still loading; the agent may be slow or reconnecting…`;
  }
  if (bytes) {
    return progress?.total
      ? `${fallback} (${bytes} / ${formatBytes(progress.total)})`
      : `${fallback} (${bytes})`;
  }
  return fallback;
}

export function gateLoadingMessage(retrying: boolean, slow: boolean): string {
  return retrying ? 'Connection interrupted, retrying…' : slow ? 'Still checking file size…' : 'Checking file size...';
}

// ── Shared styles ─────────────────────────────────────────────────────────

export const styles: Record<string, React.CSSProperties> = {
  container: {
    height: '100%', overflow: 'auto', padding: 20,
    background: c.bg, minWidth: 0, position: 'relative',
    fontFamily: font.sans,
  },
  markdownContainer: {
    height: '100%', overflow: 'auto',
    background: c.bg, minWidth: 0,
  },
  markdown: {
    padding: 20, color: c.text, fontSize: 14, lineHeight: 1.7,
    overflowWrap: 'break-word', wordBreak: 'break-word',
    fontFamily: font.sans,
  },
  tableWrap: {
    overflowX: 'auto',
  },
  codeContainer: {
    height: '100%', overflow: 'auto',
    background: c.bg, minWidth: 0,
  },
  monacoContainer: {
    display: 'flex', flexDirection: 'column', height: '100%',
    background: c.bg, minWidth: 0, overflow: 'hidden',
  },
  monacoEditorHost: {
    flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden',
  },
  // Image viewer owns a flex column that fills the preview pane. Without
  // display:flex on the root, imageStage's flex:1 is ignored and tall images
  // overflow/clip instead of fitting (maxHeight:100% needs a definite parent).
  imageViewer: {
    display: 'flex', flexDirection: 'column',
    height: '100%', overflow: 'hidden', padding: 0,
    background: c.bg, minWidth: 0, position: 'relative',
    fontFamily: font.sans,
  },
  image: {
    maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto',
    objectFit: 'contain', display: 'block',
  },
  htmlFrame: { width: '100%', height: '100%', border: 'none', background: c.surface },
  htmlContainer: {
    display: 'flex', flexDirection: 'column', height: '100%',
    background: c.bg, minWidth: 0,
  },
  htmlToolbar: {
    display: 'flex', alignItems: 'center', gap: 6,
    padding: '6px 12px', borderBottom: `1px solid ${c.border}`,
    background: c.bgSubtle, flexShrink: 0,
  },
  toolbarBtn: {
    padding: '4px 10px', borderRadius: radius.sm, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 12, lineHeight: 1, whiteSpace: 'nowrap', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  toolbarPath: {
    flex: 1, minWidth: 0, textAlign: 'right', color: c.textMuted, fontSize: 11,
    fontFamily: font.mono, overflow: 'hidden', textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  htmlContent: {
    flex: 1, position: 'relative', overflow: 'hidden',
  },
  code: {
    fontFamily: font.mono,
    fontSize: 13, color: c.text,
    whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.5,
    margin: 0, padding: '0 16px',
  },
  codeToolbar: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '5px 10px', gap: 8, minWidth: 0, overflow: 'hidden',
    borderBottom: `1px solid ${c.border}`, background: c.bgSubtle,
    flexShrink: 0,
  },
  metaInfo: {
    color: c.textMuted, fontSize: 11, fontFamily: font.mono,
    flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  toolBtn: {
    padding: '3px 8px', borderRadius: radius.sm, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 11, lineHeight: 1.2, whiteSpace: 'nowrap', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  toolBtnCopied: {
    padding: '3px 8px', borderRadius: radius.sm, border: `1px solid ${c.success}`,
    background: c.successBg, color: c.success, cursor: 'default',
    fontSize: 11, lineHeight: 1.2, whiteSpace: 'nowrap', flexShrink: 0,
  },
  imageStage: {
    flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
    overflow: 'hidden', position: 'relative', minHeight: 0, width: '100%',
    // Pinch / drag handled via pointer events; avoid browser pan-zoom steal.
    touchAction: 'none',
  },
  imageToolbar: {
    position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)',
    display: 'flex', alignItems: 'center', gap: 4,
    padding: '4px 6px', borderRadius: radius.pill,
    background: c.surface, border: `1px solid ${c.border}`,
    boxShadow: shadow.md, zIndex: 10,
  },
  imgToolBtn: {
    padding: '4px 10px', borderRadius: radius.pill, border: 'none',
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 12, lineHeight: 1, minWidth: 28, transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  imgZoomLabel: {
    color: c.text, fontSize: 11, fontFamily: font.mono,
    minWidth: 36, textAlign: 'center',
  },
  imgToolDivider: {
    width: 1, height: 14, background: c.border, margin: '0 2px',
  },
  csvTableWrap: {
    flex: 1, overflow: 'auto', background: c.surface,
  },
  csvTable: {
    borderCollapse: 'collapse', width: '100%', fontSize: 12,
    fontFamily: font.mono,
  },
  csvTh: {
    padding: '6px 10px', textAlign: 'left', fontWeight: 600,
    color: c.text, background: c.bgMuted,
    borderBottom: `1px solid ${c.border}`,
    borderRight: `1px solid ${c.borderSubtle}`,
    position: 'sticky', top: 0, zIndex: 1,
    whiteSpace: 'nowrap',
  },
  csvTd: {
    padding: '4px 10px', color: c.textSecondary,
    borderBottom: `1px solid ${c.borderSubtle}`,
    borderRight: `1px solid ${c.borderSubtle}`,
    whiteSpace: 'nowrap', verticalAlign: 'top',
  },
  denied: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', height: '100%', gap: 8,
  },
  deniedTitle: { color: c.warning, fontSize: 16, fontWeight: 600, margin: 0 },
  deniedText: { color: c.textMuted, fontSize: 13, marginTop: 4 },
  download: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', height: '100%', gap: 12,
  },
  largeImageWarning: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', height: '100%', gap: 12,
  },
  largeImageTitle: { color: c.warning, fontSize: 15, fontWeight: 600, margin: 0 },
  largeImageText: { color: c.textMuted, fontSize: 13, margin: 0 },
  loadImageBtn: {
    padding: '8px 24px', borderRadius: radius.md, border: 'none',
    background: c.accent, color: '#fff', cursor: 'pointer', fontSize: 13,
    fontWeight: 500, transition: 'background 0.15s',
  },
  downloadText: { color: c.textMuted, fontSize: 14 },
  downloadLink: { color: c.accent, fontSize: 13, textDecoration: 'none' },
  loadingText: { color: c.textMuted },
  errorText: { color: c.danger, marginBottom: 8, textAlign: 'center', fontSize: 13 },
  cancelBtn: {
    padding: '4px 12px', borderRadius: radius.sm, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer', fontSize: 12,
  },
  retryBtn: {
    padding: '6px 16px', borderRadius: radius.md, border: `1px solid ${c.accent}`,
    background: 'transparent', color: c.accent, cursor: 'pointer', fontSize: 13,
    fontWeight: 500, transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  // Loading overlay styles
  overlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    background: 'rgba(255, 255, 255, 0.92)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 100, backdropFilter: 'blur(2px)',
  },
  overlayContent: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16,
  },
  spinner: {
    width: 36, height: 36,
    border: `3px solid ${c.border}`,
    borderTopColor: c.accent,
    borderRadius: '50%',
    animation: 'spin 0.8s linear infinite',
  },
  overlayText: {
    color: c.textSecondary, fontSize: 13, margin: 0, textAlign: 'center',
  },
  progressBar: {
    width: 200, height: 4, background: c.border,
    borderRadius: radius.pill, overflow: 'hidden',
  },
  progressFill: {
    height: '100%', background: c.accent, transition: 'width 0.3s ease',
  },
  overlayCancelBtn: {
    padding: '6px 20px', borderRadius: radius.md,
    border: `1px solid ${c.border}`, background: 'transparent',
    color: c.textSecondary, cursor: 'pointer', fontSize: 13,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
};
