import { useState } from 'react';
import { detectVersionMismatch, getBuildVersion, reloadForUpdate } from '../state/appUpdate';
import { c, radius, shadow } from '../theme';

const VERSION_TOAST_DISMISS_KEY = 'filebox.newVersionDismissed';

function getDismissedVersion(): string | null {
  try {
    return sessionStorage.getItem(VERSION_TOAST_DISMISS_KEY);
  } catch {
    return null;
  }
}

function setDismissedVersion(v: string) {
  try {
    sessionStorage.setItem(VERSION_TOAST_DISMISS_KEY, v);
  } catch {
    /* ignore */
  }
}

// Mounted from the first health response. Keep the baseline even while the
// mobile drawer covers this corner or the hub temporarily changes version.
export function VersionToast({ version, hidden }: { version: string; hidden: boolean }) {
  const [baseline] = useState(() => getBuildVersion() ?? version);
  const [dismissed, setDismissed] = useState(getDismissedVersion);
  const [reloadingUpdate, setReloadingUpdate] = useState(false);
  const newVersion = detectVersionMismatch(version, baseline, dismissed);
  if (hidden || !newVersion) return null;

  function handleReload() {
    if (reloadingUpdate) return;
    setReloadingUpdate(true);
    void reloadForUpdate();
  }

  function handleDismissVersion() {
    setDismissedVersion(version);
    setDismissed(version);
  }

  return (
    <div style={styles.versionToast}>
      <div style={styles.versionToastText}>
        New version available (v{newVersion}). Reload to update.
      </div>
      <div style={styles.versionToastActions}>
        <button
          type="button"
          onClick={handleReload}
          disabled={reloadingUpdate}
          style={styles.versionToastReload}
        >
          {reloadingUpdate ? 'Reloading…' : 'Reload'}
        </button>
        <button
          type="button"
          onClick={handleDismissVersion}
          disabled={reloadingUpdate}
          style={styles.versionToastDismiss}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

const styles = {
  versionToast: {
    position: 'fixed',
    bottom: 'max(16px, env(safe-area-inset-bottom, 0px))',
    left: 'max(16px, env(safe-area-inset-left, 0px))',
    zIndex: 1000,
    padding: '12px 16px', borderRadius: radius.lg,
    background: c.surface, border: `1px solid ${c.accent}`,
    boxShadow: shadow.lg,
    display: 'flex', flexDirection: 'column', gap: 10,
    maxWidth: 'calc(100vw - 32px)', minWidth: 240,
  },
  versionToastText: { color: c.text, fontSize: 13, lineHeight: 1.4 },
  versionToastActions: { display: 'flex', gap: 8 },
  versionToastReload: {
    padding: '6px 16px', borderRadius: radius.md, border: 'none',
    background: c.accent, color: c.onAccent, cursor: 'pointer', fontSize: 12,
    fontWeight: 500, transition: 'background 0.15s',
  },
  versionToastDismiss: {
    padding: '6px 16px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer', fontSize: 12,
    fontWeight: 500, transition: 'all 0.15s',
  },
} satisfies Record<string, React.CSSProperties>;
