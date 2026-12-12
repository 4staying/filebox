import { useEffect, type CSSProperties } from 'react';
import type { InstallGuideKind } from '../state/usePwaInstall';
import { c, font, radius, shadow } from '../theme';
import {
  IconBrandMark,
  IconClose,
  IconMoreVertical,
  IconOpenExternal,
  IconShareIos,
} from './icons';

interface Props {
  guide: InstallGuideKind | null;
  onClose: () => void;
}

/**
 * Compact 2-step install guide for mobile browsers that do not expose
 * `beforeinstallprompt` (Firefox Android, OEM Android browsers, in-app
 * WebViews such as WeChat/Feishu/DingTalk, and iOS Safari).
 */
export function PwaInstallGuideDialog({ guide, onClose }: Props) {
  useEffect(() => {
    if (!guide) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [guide, onClose]);

  if (!guide) return null;

  return (
    <div
      style={styles.backdrop}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="filebox-pwa-install-title"
    >
      <div style={styles.card} onClick={(event) => event.stopPropagation()}>
        <div style={styles.header}>
          <div style={styles.titleRow}>
            <IconBrandMark alt="" style={{ width: 20, height: 20 }} />
            <h2 id="filebox-pwa-install-title" style={styles.title}>
              Install filebox
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={styles.closeBtn}
            aria-label="Close"
            title="Close"
          >
            <IconClose style={{ width: 15, height: 15 }} />
          </button>
        </div>

        <p style={styles.lead}>
          {guide === 'in-app'
            ? 'In-app browsers cannot install web apps directly. Open filebox in your system browser first.'
            : 'Add filebox to your Home Screen to open it as a full-screen app.'}
        </p>

        <ol style={styles.steps}>
          {guide === 'in-app' && (
            <>
              <li style={styles.step}>
                <span style={styles.stepNum}>1</span>
                <span style={styles.stepText}>
                  Tap the top-right{' '}
                  <span style={styles.inlineChip}>
                    <IconOpenExternal style={{ width: 12, height: 12 }} />
                    <span>Menu</span>
                  </span>{' '}
                  and choose <strong>Open in browser</strong> (Chrome, Edge, or Safari).
                </span>
              </li>
              <li style={styles.step}>
                <span style={styles.stepNum}>2</span>
                <span style={styles.stepText}>
                  Tap <strong>Install app</strong> or choose <strong>Add to Home screen</strong> in your browser.
                </span>
              </li>
            </>
          )}

          {guide === 'android-firefox' && (
            <>
              <li style={styles.step}>
                <span style={styles.stepNum}>1</span>
                <span style={styles.stepText}>
                  Tap the browser{' '}
                  <span style={styles.inlineChip}>
                    <IconMoreVertical style={{ width: 12, height: 12 }} />
                    <span>Menu</span>
                  </span>{' '}
                  button.
                </span>
              </li>
              <li style={styles.step}>
                <span style={styles.stepNum}>2</span>
                <span style={styles.stepText}>
                  Choose <strong>Install</strong> (or <strong>Add app to Home screen</strong>).
                </span>
              </li>
            </>
          )}

          {guide === 'android-browser' && (
            <>
              <li style={styles.step}>
                <span style={styles.stepNum}>1</span>
                <span style={styles.stepText}>
                  Tap the browser{' '}
                  <span style={styles.inlineChip}>
                    <IconMoreVertical style={{ width: 12, height: 12 }} />
                    <span>Menu</span>
                  </span>{' '}
                  button.
                </span>
              </li>
              <li style={styles.step}>
                <span style={styles.stepNum}>2</span>
                <span style={styles.stepText}>
                  Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </span>
              </li>
            </>
          )}

          {guide === 'ios' && (
            <>
              <li style={styles.step}>
                <span style={styles.stepNum}>1</span>
                <span style={styles.stepText}>
                  Tap the browser{' '}
                  <span style={styles.inlineChip}>
                    <IconShareIos style={{ width: 13, height: 13 }} />
                    <span>Share</span>
                  </span>{' '}
                  button.
                </span>
              </li>
              <li style={styles.step}>
                <span style={styles.stepNum}>2</span>
                <span style={styles.stepText}>
                  Scroll down and choose <strong>Add to Home Screen</strong>.
                </span>
              </li>
            </>
          )}
        </ol>

        {(guide === 'android-browser' || guide === 'android-firefox') && (
          <p style={styles.tip}>
            On Xiaomi, Huawei, OPPO, or vivo phones, if the icon does not appear, enable{' '}
            <strong>Home screen shortcuts</strong> for this browser in system App Permissions.
          </p>
        )}

        <div style={styles.footer}>
          <button type="button" onClick={onClose} style={styles.doneBtn}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 400,
    background: c.bgOverlay,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding:
      'max(16px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px)) max(16px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px))',
    boxSizing: 'border-box',
  },
  card: {
    width: '100%',
    maxWidth: 332,
    background: c.surface,
    border: `1px solid ${c.border}`,
    borderRadius: radius.lg,
    boxShadow: shadow.lg,
    padding: 16,
    fontFamily: font.sans,
    color: c.text,
    boxSizing: 'border-box',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: 14.5,
    fontWeight: 600,
    letterSpacing: '-0.015em',
    color: c.text,
  },
  closeBtn: {
    width: 26,
    height: 26,
    padding: 0,
    border: 'none',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.textMuted,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
  },
  lead: {
    margin: '0 0 12px',
    fontSize: 12.5,
    lineHeight: 1.45,
    color: c.textSecondary,
  },
  steps: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  step: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    padding: '8px 10px',
    borderRadius: radius.md,
    background: c.bgSubtle,
    border: `1px solid ${c.borderSubtle}`,
    fontSize: 12.5,
    lineHeight: 1.45,
    color: c.text,
  },
  stepNum: {
    width: 18,
    height: 18,
    borderRadius: radius.pill,
    background: c.accentBg,
    color: c.accent,
    fontSize: 11,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 1,
  },
  stepText: {
    flex: 1,
    minWidth: 0,
  },
  inlineChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: '1px 5px',
    borderRadius: radius.sm,
    background: c.surface,
    border: `1px solid ${c.border}`,
    fontSize: 11.5,
    fontWeight: 500,
    color: c.text,
    verticalAlign: 'baseline',
  },
  tip: {
    margin: '10px 0 0',
    fontSize: 11.5,
    lineHeight: 1.45,
    color: c.textMuted,
  },
  footer: {
    marginTop: 14,
    display: 'flex',
    justifyContent: 'flex-end',
  },
  doneBtn: {
    height: 30,
    padding: '0 12px',
    borderRadius: radius.sm,
    border: 'none',
    background: c.accent,
    color: c.onAccent,
    fontSize: 12.5,
    fontWeight: 500,
    fontFamily: font.sans,
    cursor: 'pointer',
  },
};
