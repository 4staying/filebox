import type { AgentInfo } from '../api/client';
import { IconChevronLeft, IconDownload, IconMenu, IconSearch } from '../components/icons';
import { c, font, radius } from '../theme';
import type { View } from './views';

interface Props {
  selectedAgent: AgentInfo | null;
  view: View;
  onBack?: () => void;
  onMenu: () => void;
  onSearch: () => void;
  onInstall?: () => void;
}

export function MobileTopBar({ selectedAgent, view, onBack, onMenu, onSearch, onInstall }: Props) {
  return (
    <div style={styles.mobileTopBar}>
      <button
        type="button"
        onClick={onMenu}
        style={styles.hamburger}
        title="Open menu"
        aria-label="Open menu"
      >
        <IconMenu />
      </button>
      <div style={styles.mobileTitleBlock}>
        <span style={styles.mobileTitle}>{selectedAgent?.name || 'filebox'}</span>
        {selectedAgent && (
          <span style={styles.mobileSubtitle}>
            <span
              style={{
                ...styles.mobileStatusDot,
                background:
                  selectedAgent.status === 'online' ? c.success
                    : selectedAgent.status === 'slow' ? c.warning
                      : c.textMuted,
              }}
            />
            <span style={styles.mobileTelemetry}>
              {selectedAgent.status}
              {selectedAgent.rtt_ms !== null ? ` (${selectedAgent.rtt_ms} ms)` : ''}
            </span>
          </span>
        )}
      </div>
      {onBack && (
        <button
          type="button"
          data-preview-back
          onClick={onBack}
          style={styles.backBtn}
          title={
            view === 'collections'
              ? 'Back to collection'
              : view === 'explorer'
                ? 'Back to Explorer'
                : 'Back to files'
          }
        >
          <IconChevronLeft />
          <span>Back</span>
        </button>
      )}
      {onInstall && (
        <button
          type="button"
          onClick={onInstall}
          style={styles.hamburger}
          title="Install app"
          aria-label="Install app"
        >
          <IconDownload style={{ width: 17, height: 17 }} />
        </button>
      )}
      {selectedAgent && (
        <button
          type="button"
          onClick={onSearch}
          style={styles.hamburger}
          title="Search"
          aria-label="Search"
        >
          <IconSearch style={{ width: 17, height: 17 }} />
        </button>
      )}
    </div>
  );
}

const styles = {
  mobileTopBar: {
    display: 'flex', alignItems: 'center', gap: 10,
    paddingTop: 'env(safe-area-inset-top, 0px)',
    paddingRight: 'max(12px, env(safe-area-inset-right, 0px))',
    paddingBottom: 0,
    paddingLeft: 'max(12px, env(safe-area-inset-left, 0px))',
    borderBottom: `1px solid ${c.border}`,
    flexShrink: 0, background: c.bgSubtle,
    minHeight: 'calc(48px + env(safe-area-inset-top, 0px))', boxSizing: 'border-box',
  },
  hamburger: {
    background: c.bgMuted, border: 'none',
    cursor: 'pointer', color: c.text, padding: 0,
    width: 36, height: 36, lineHeight: 1,
    borderRadius: radius.md,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexShrink: 0,
  },
  mobileTitleBlock: {
    flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1,
  },
  mobileTitle: {
    fontSize: 14, fontWeight: 600, color: c.text,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    letterSpacing: '-0.01em', lineHeight: 1.2,
  },
  mobileSubtitle: {
    display: 'flex', alignItems: 'center', gap: 5,
    fontSize: 11, color: c.textMuted, fontWeight: 400,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  mobileTelemetry: {
    fontSize: 11, letterSpacing: '-0.01em',
  },
  mobileStatusDot: {
    width: 6, height: 6, borderRadius: '50%', flexShrink: 0,
  },
  backBtn: {
    background: 'transparent', border: `1px solid ${c.border}`, borderRadius: radius.md,
    color: c.textSecondary, fontSize: 12.5, padding: '0 10px 0 6px', cursor: 'pointer',
    flexShrink: 0, height: 34,
    display: 'flex', alignItems: 'center', gap: 2, fontFamily: font.sans, fontWeight: 500,
  },
} satisfies Record<string, React.CSSProperties>;
