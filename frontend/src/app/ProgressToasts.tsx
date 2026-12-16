import { useEffect, useRef, useState } from 'react';
import { useSse } from '../state/events';
import { c, radius, shadow, font } from '../theme';

interface ProgressEvent {
  req_id: string;
  phase: string;
  processed: number;
  total: number | null;
  message: string | null;
}

const EXPIRE_MS = 5000;

// Subscribe here so each progress tick only renders the toast stack.
export function ProgressToasts() {
  const [progress, setProgress] = useState(() => new Map<string, ProgressEvent>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  useSse(({ event, data }) => {
    if (event !== 'progress') return;
    const { req_id: id, phase, processed, total, message } = data;
    if (typeof id !== 'string' || typeof phase !== 'string' || typeof processed !== 'number') return;
    // Search and Office own their overlays. Office progress counts steps, not bytes.
    if (phase === 'search' || id.startsWith('office_convert_')) return;

    const item = {
      req_id: id, phase, processed,
      total: typeof total === 'number' ? total : null,
      message: typeof message === 'string' ? message : null,
    };
    setProgress(previous => new Map(previous).set(id, item));
    const pending = timers.current;
    clearTimeout(pending.get(id));
    pending.set(id, setTimeout(() => {
      pending.delete(id);
      setProgress(previous => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
    }, EXPIRE_MS));
  });

  if (!progress.size) return null;
  return (
    <div style={styles.progressToast}>
      {Array.from(progress.values()).map((p) => (
        <div key={p.req_id} style={styles.progressItem}>
          <span style={styles.progressPhase}>{p.phase}</span>
          {p.message && <span style={styles.progressMsg}>{p.message}</span>}
          {p.total !== null && (
            <span style={styles.progressBytes}>
              {formatBytes(p.processed)} / {formatBytes(p.total)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const styles = {
  progressToast: {
    position: 'fixed',
    bottom: 'max(16px, env(safe-area-inset-bottom, 0px))',
    right: 'max(16px, env(safe-area-inset-right, 0px))',
    zIndex: 1000,
    display: 'flex', flexDirection: 'column', gap: 6,
    maxWidth: 'calc(100vw - 32px)',
  },
  progressItem: {
    padding: '10px 14px', borderRadius: radius.lg,
    background: c.surface, border: `1px solid ${c.border}`,
    boxShadow: shadow.lg,
    display: 'flex', alignItems: 'center', gap: 10,
    fontSize: 12, color: c.textSecondary,
  },
  progressPhase: { color: c.accent, fontWeight: 600 },
  progressMsg: { color: c.text },
  progressBytes: { color: c.textMuted, fontFamily: font.mono },
} satisfies Record<string, React.CSSProperties>;
