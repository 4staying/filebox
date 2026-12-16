import { c, radius, shadow, font } from '../theme';

export const SIDEBAR_W_EXPANDED = 180;
export const SIDEBAR_W_COLLAPSED = 48;
export const SIDEBAR_WIDTH_MS = 180;

export const styles = {
  sidebarSlot: {
    flexShrink: 0,
    position: 'relative',
    alignSelf: 'stretch',
    background: c.bgSubtle,
  },
  sidebarPanel: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    background: c.bgSubtle,
    borderRight: `1px solid ${c.border}`,
    boxSizing: 'border-box',
    // z-index: expand grows over the main column until the spacer commits.
    zIndex: 30,
    transition: `width ${SIDEBAR_WIDTH_MS}ms ease`,
  },
  sidebarPanelOverlaying: {
    boxShadow: shadow.lg,
  },
  // Mobile drawer base (width overridden by sidebarDrawer).
  sidebarExpanded: {
    width: SIDEBAR_W_EXPANDED, borderRight: `1px solid ${c.border}`, display: 'flex',
    flexDirection: 'column', flexShrink: 0, background: c.bgSubtle,
    overflow: 'hidden',
  },
  sidebarDrawer: {
    position: 'absolute', top: 0, left: 0, bottom: 0, zIndex: 200,
    width: 'min(280px, 84vw)', maxWidth: 300,
    paddingTop: 'env(safe-area-inset-top, 0px)',
    paddingBottom: 'env(safe-area-inset-bottom, 0px)',
    paddingLeft: 'env(safe-area-inset-left, 0px)',
    boxSizing: 'border-box',
    transition: 'transform 0.22s ease',
    boxShadow: shadow.lg, background: c.bgSubtle,
  },
  sidebarHeader: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    gap: 6, borderBottom: `1px solid ${c.border}`,
    background: c.bgSubtle, flexShrink: 0,
  },
  sidebarHeaderCompact: {
    padding: '0 8px 0 10px', height: 54, boxSizing: 'border-box',
  },
  sidebarHeaderMobile: {
    padding: '0 10px 0 14px', height: 58, boxSizing: 'border-box',
  },
  sidebarHeaderCollapsed: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    height: 54, borderBottom: `1px solid ${c.border}`,
    boxSizing: 'border-box',
  },
  brandRow: {
    display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1,
  },
  brandMark: {
    flexShrink: 0, display: 'flex',
    alignItems: 'center', justifyContent: 'center',
    filter: shadow.brand,
  },
  logo: {
    margin: 0, fontSize: 14.5, color: c.text, fontWeight: 600,
    letterSpacing: '-0.025em', lineHeight: 1, whiteSpace: 'nowrap',
    fontFamily: font.sans,
  },
  headerIconBtn: {
    background: 'transparent', border: 'none', color: c.textMuted,
    cursor: 'pointer', padding: 0, display: 'flex',
    alignItems: 'center', justifyContent: 'center',
    borderRadius: radius.sm, flexShrink: 0,
    transition: 'background 0.12s, color 0.12s',
    width: 28, height: 28, boxSizing: 'border-box',
  },
  collapseToggleCollapsed: {
    background: 'transparent', border: 'none', color: c.accent, cursor: 'pointer',
    width: 40, height: 40, display: 'flex',
    alignItems: 'center', justifyContent: 'center',
    borderRadius: radius.md, padding: 0,
  },
  // Sections use spacing + a single hairline rule — not a box per block.
  sidebarSection: { padding: '8px 6px 4px' },
  sidebarSectionMobile: { padding: '10px 8px 6px' },
  sidebarSectionCollapsed: { padding: '8px 4px 4px' },
  sectionRule: {
    height: 1, background: c.border,
    margin: '2px 10px', flexShrink: 0, opacity: 0.65,
  },
  // Scrollable middle of the sidebar (between header and footer). The two
  // non-obvious props: `flex: 1` so it absorbs the space the header/footer
  // don't, and `minHeight: 0` to override the flex default `min-height:auto`,
  // which would otherwise grow this box to fit content and push the footer off
  // a short viewport (the exact bug this fixes). `overflowY:auto` then scrolls.
  sidebarScroll: {
    flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
    display: 'flex', flexDirection: 'column',
    padding: '2px 0 6px',
  },
  sectionHeader: {
    fontSize: 10, textTransform: 'uppercase', color: c.textMuted,
    letterSpacing: '0.05em', marginBottom: 4, fontWeight: 600,
    padding: '0 6px 0 8px',
  },
  nav: { display: 'flex', flexDirection: 'column', gap: 1 },
  navCollapsed: { display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' },
  navBtn: {
    position: 'relative',
    padding: '0 6px 0 0', borderRadius: radius.sm, border: 'none',
    color: c.textSecondary, cursor: 'pointer', fontSize: 12.5, textAlign: 'left',
    background: 'transparent', fontWeight: 500, transition: 'background 0.12s, color 0.12s',
    display: 'flex', alignItems: 'center', gap: 0,
    width: '100%', fontFamily: font.sans, boxSizing: 'border-box',
    height: 30,
  },
  navBtnHover: {
    background: c.bgMuted, color: c.text,
  },
  navBtnActive: {
    background: c.accentBg, color: c.accent, fontWeight: 600,
  },
  navBtnCollapsed: {
    padding: 0, borderRadius: radius.sm, border: 'none',
    color: c.textSecondary, cursor: 'pointer',
    background: 'transparent', transition: 'background 0.12s, color 0.12s',
    width: 36, height: 30, display: 'flex',
    alignItems: 'center', justifyContent: 'center',
  },
  navBtnCollapsedHover: {
    background: c.bgMuted, color: c.text,
  },
  navBtnCollapsedActive: {
    background: c.accentBg, color: c.accent,
  },
  navRail: {
    position: 'absolute', left: 0, top: 6, bottom: 6, width: 2,
    borderRadius: radius.pill, transition: 'background 0.12s',
  },
  navIcon: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 28, flexShrink: 0,
  },
  navIconActive: { color: c.accent },
  navLabel: {
    flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
    whiteSpace: 'nowrap', letterSpacing: '-0.01em',
  },
  sidebarFooter: {
    padding: '6px 6px 8px', borderTop: `1px solid ${c.border}`,
    flexShrink: 0, background: c.bgSubtle,
  },
  sidebarFooterCollapsed: {
    padding: '6px 0 8px', borderTop: `1px solid ${c.border}`,
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
  },
  footerStrip: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    gap: 4, minHeight: 26,
  },
  logoutBtn: {
    padding: '3px 5px', borderRadius: radius.sm, border: 'none',
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 11.5, transition: 'background 0.12s, color 0.12s',
    display: 'inline-flex', alignItems: 'center', gap: 4,
    fontFamily: font.sans, fontWeight: 500, boxSizing: 'border-box',
    height: 26, flexShrink: 0,
  },
  logoutBtnHover: {
    background: c.bgMuted, color: c.text,
  },
  logoutBtnCollapsed: {
    padding: 0, borderRadius: radius.sm, border: 'none',
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    width: 36, height: 30, display: 'flex',
    alignItems: 'center', justifyContent: 'center',
    transition: 'background 0.12s, color 0.12s',
  },
  logoutBtnCollapsedHover: {
    background: c.bgMuted, color: c.text,
  },
  aboutEntry: {
    display: 'inline-flex', alignItems: 'center',
    padding: '3px 5px', background: 'transparent', border: 'none',
    cursor: 'pointer', borderRadius: radius.sm,
    transition: 'background 0.12s', minWidth: 0,
  },
  aboutVersion: {
    fontFamily: font.mono, fontSize: 10.5, color: c.textMuted,
    fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em',
  },
  aboutEntryCollapsed: {
    background: 'none', border: 'none', cursor: 'pointer',
    padding: '2px 0', borderRadius: radius.sm, color: c.textMuted,
  },
  aboutVersionCollapsed: {
    fontFamily: font.mono, fontSize: 9, color: c.textMuted,
    letterSpacing: '-0.03em',
  },
  // ── Mobile overlay ──
  overlay: {
    position: 'fixed', inset: 0, zIndex: 150,
    background: c.bgOverlay,
  },
} satisfies Record<string, React.CSSProperties>;
