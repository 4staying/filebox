import { Fragment, useLayoutEffect, useRef, type CSSProperties } from 'react';
import { c, font, radius } from '../theme';
import { directoryChain, splitNodeKey } from './explorerTree';

export function OpenFolder() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden style={{ flexShrink: 0 }}>
      <path d="M1.5 12V4a1 1 0 0 1 1-1h3.3L7.4 4.6h5.1a1 1 0 0 1 1 1V7"
        stroke={c.accent} strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M1.5 12.5 3 7.7a1 1 0 0 1 1-.7h10.5l-1.4 4.8a1 1 0 0 1-1 .7Z"
        fill={c.accentBg} stroke={c.accent} strokeWidth="1.25" strokeLinejoin="round" />
    </svg>
  );
}

type Action = (root: string, path: string) => void;

export type ExplorerLayout = 'tiny' | 'compact' | 'medium' | 'wide';

interface Props {
  id: string | null;
  openCount: number;
  rootCount: number;
  layout: ExplorerLayout;
  onJump: Action;
  onCollapse: Action;
  onKeep: Action;
}

export function ExplorerTrail({ id, openCount, rootCount, layout, onJump, onCollapse, onKeep }: Props) {
  const trail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = trail.current;
    if (!el) return;
    const follow = () => { el.scrollLeft = el.scrollWidth; };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [id]);

  if (!id) {
    return (
      <div style={styles.bar}>
        <span>{rootCount} {rootCount === 1 ? 'root' : 'roots'}</span>
        <span style={{ color: c.textMuted }}>·</span>
        <span>{openCount} open</span>
      </div>
    );
  }
  const { root, path } = splitNodeKey(id);
  const chain = directoryChain(path);
  const compact = layout === 'compact' || layout === 'tiny';
  const label = path === '/' ? root : path.slice(path.lastIndexOf('/') + 1);
  return (
    <nav style={styles.bar} aria-label="Explorer folder path">
      <OpenFolder />
      <div ref={trail} style={styles.trail}>
        {chain.map((part, i) => (
          <Fragment key={part}>
            {i > 0 && (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden style={{ flexShrink: 0 }}>
                <path d="m6 4 4 4-4 4" stroke={c.textMuted} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            <button type="button" style={{ ...styles.crumb, ...(part === path ? styles.current : {}) }}
              title={root + part} aria-label={`Go to ${root}${part}`}
              onClick={() => onJump(root, part)}>
              {i === 0 ? root : part.slice(part.lastIndexOf('/') + 1)}
            </button>
          </Fragment>
        ))}
      </div>
      <button type="button" style={styles.action} title={`Collapse ${label}`}
        aria-label={`Collapse current folder ${label}`} onClick={() => onCollapse(root, path)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
          <path d="M3 4h10m-9 7 4-4 4 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {layout !== 'tiny' && 'Collapse'}
      </button>
      {openCount > chain.length && (
        <button type="button" style={styles.action} title="Collapse all folders outside this path"
          aria-label="Collapse other folders" onClick={() => onKeep(root, path)}>
          {compact ? (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path d="M2 4h5m-5 8h5M4 4v8m5-4h5m-3-2-2 2 2 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : 'Collapse others'}
        </button>
      )}
    </nav>
  );
}

const button: CSSProperties = {
  display: 'flex', alignItems: 'center', flexShrink: 0, gap: 3, cursor: 'pointer',
  fontFamily: font.sans, fontSize: 11.5, whiteSpace: 'nowrap', color: c.textSecondary,
  height: 22, border: 'none', background: 'transparent', borderRadius: radius.sm,
};
const styles: Record<string, CSSProperties> = {
  bar: {
    display: 'flex', alignItems: 'center', gap: 6, height: 32, flexShrink: 0,
    padding: '0 10px 0 12px', background: c.bgSubtle, color: c.textSecondary,
    borderBottom: `1px solid ${c.border}`, fontSize: 11.5, boxSizing: 'border-box',
  },
  trail: {
    flex: 1, minWidth: 0, display: 'flex', alignItems: 'center',
    overflowX: 'auto', scrollbarWidth: 'none',
  },
  crumb: {
    ...button, display: 'block', padding: '0 4px', maxWidth: '92%',
    overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 500,
  },
  current: { color: c.accentHover, fontWeight: 600 },
  action: { ...button, padding: '0 5px', border: `1px solid ${c.border}`, background: c.bg },
};
