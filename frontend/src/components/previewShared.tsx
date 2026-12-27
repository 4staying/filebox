import { useState, useEffect, useRef } from 'react';
import { styles } from './previewPresentation';
import { FileDownloadLink } from './FileDownloadLink';

// ── useMounted ────────────────────────────────────────────────────────────
// Prevents state updates after a component unmounts. Reset on each setup so
// React StrictMode's "setup → cleanup → setup" cycle doesn't leave us
// permanently unmounted after the first cleanup.

function useMounted() {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  return mountedRef;
}

// Key by the event so a new hint gets its own timeout. Keep the update
// inside the hint to avoid re-rendering the document when it disappears.
export function PreviewHint({ message, style }: { message: string; style?: React.CSSProperties }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 4000);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? <span role="status" style={style} title={message}>{message}</span> : null;
}

// ── LoadingOverlay ────────────────────────────────────────────────────────

export function LoadingOverlay({ message, onCancel }: {
  message?: string;
  onCancel?: () => void;
}) {
  return (
    <div style={styles.overlay}>
      <div style={styles.overlayContent}>
        <div style={styles.spinner} />
        <p style={styles.overlayText}>{message || 'Loading...'}</p>
        {onCancel && (
          <button onClick={onCancel} style={styles.overlayCancelBtn}>Cancel</button>
        )}
      </div>
    </div>
  );
}

export function FileGateError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div style={styles.container} role="alert">
      <div style={styles.largeImageWarning}>
        <p style={styles.errorText}>{message}</p>
        <button onClick={onRetry} style={styles.retryBtn}>Retry</button>
      </div>
    </div>
  );
}

export function LargeFileWarning({ size, flavor, onForceLoad, agentId, root, path }: {
  size: number;
  flavor: string;
  onForceLoad: () => void;
  agentId: string;
  root: string;
  path: string;
}) {
  const sizeMB = (size / (1024 * 1024)).toFixed(1);
  return (
    <div style={styles.container}>
      <div style={styles.largeImageWarning}>
        <p style={styles.largeImageTitle}>Large {flavor} ({sizeMB} MB)</p>
        <p style={styles.largeImageText}>Loading may use significant memory or freeze the tab.</p>
        <button onClick={onForceLoad} style={styles.loadImageBtn}>Load anyway</button>
        <FileDownloadLink
          agentId={agentId}
          root={root}
          path={path}
          style={styles.downloadLink}
        >
          Download instead
        </FileDownloadLink>
      </div>
    </div>
  );
}

// ── CopyButton ────────────────────────────────────────────────────────────

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useMounted();

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  async function handleClick() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      document.body.removeChild(ta);
    }
    if (!mounted.current) return;
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (mounted.current) setCopied(false);
    }, 2000);
  }

  return (
    <button onClick={handleClick} style={copied ? styles.toolBtnCopied : styles.toolBtn}>
      {copied ? 'Copied!' : label}
    </button>
  );
}
