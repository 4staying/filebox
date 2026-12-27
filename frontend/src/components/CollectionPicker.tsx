import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentInfo, CollectionInfo } from '../api/client';
import * as api from '../api/client';
import { useIsMobile } from '../state/useIsMobile';
import { c, font, menuList, menuListItemStyle, menuListSubStyle, radius, shadow, toolbarHeight } from '../theme';
import { TextInput } from './TextInput';
import { IconCheck, IconClose } from './icons';

interface TargetFile {
  root: string;
  path: string;
}

interface Props {
  agent: AgentInfo;
  target: TargetFile;
  anchorEl?: HTMLElement | null;
  anchorPoint?: { x: number; y: number } | null;
  onClose: () => void;
  onChanged: () => void;
}

type PanelPos = {
  top?: number;
  bottom?: number;
  left: number;
  maxHeight: number;
};

const PANEL_WIDTH = 280;

export function CollectionPicker({ agent, target, anchorEl, anchorPoint, onClose, onChanged }: Props) {
  const isMobile = useIsMobile();
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const [panelPos, setPanelPos] = useState<PanelPos | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);

  const collections = agent.collections ?? [];

  const placePanel = useCallback(() => {
    if (isMobile) return;
    const gap = 4;
    const margin = 8;

    let rect: { top: number; bottom: number; left: number };
    if (anchorEl != null) {
      // Virtualized lists unmount rows once they leave the viewport. Never keep
      // a picker positioned against a detached button (its rect collapses to
      // zero and the panel would jump to a viewport corner).
      if (!anchorEl.isConnected) {
        onClose();
        return;
      }
      rect = anchorEl.getBoundingClientRect();
    } else if (anchorPoint) {
      rect = { top: anchorPoint.y, bottom: anchorPoint.y, left: anchorPoint.x };
    } else {
      const top = Math.max(margin, Math.round((window.innerHeight - 320) / 2));
      const left = Math.max(margin, Math.round((window.innerWidth - PANEL_WIDTH) / 2));
      setPanelPos({ top, left, maxHeight: Math.max(160, Math.min(360, window.innerHeight - margin * 2)) });
      return;
    }

    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    // Prefer below when there is room; otherwise flip above. When flipping,
    // anchor with CSS `bottom` (not a guessed `top`) so a short panel stays
    // glued to the trigger instead of floating mid-viewport under a 280px
    // height estimate.
    const openBelow = spaceBelow >= 160 || spaceBelow >= spaceAbove;
    const maxHeight = openBelow
      ? Math.max(120, Math.min(360, spaceBelow - gap))
      : Math.max(120, Math.min(360, spaceAbove - gap));
    const left = Math.max(
      margin,
      Math.min(rect.left, window.innerWidth - PANEL_WIDTH - margin),
    );
    const next: PanelPos = openBelow
      ? { top: rect.bottom + gap, left, maxHeight }
      : {
          // Panel bottom edge sits just above the trigger; content height
          // can change (create form, errors) without leaving a gap.
          bottom: window.innerHeight - rect.top + gap,
          left,
          maxHeight,
        };
    setPanelPos((prev) => {
      if (
        prev
        && prev.top === next.top
        && prev.bottom === next.bottom
        && prev.left === next.left
        && prev.maxHeight === next.maxHeight
      ) {
        return prev;
      }
      return next;
    });
  }, [isMobile, anchorEl, anchorPoint, onClose]);

  useEffect(() => {
    if (isMobile) return;
    placePanel();
    const onReposition = () => placePanel();
    const onScroll = (event: Event) => {
      // Scrolling the panel's own list must not reposition (or close) it: the
      // hover-only trigger is usually unmounted once the pointer is here.
      const t = event.target;
      if (t instanceof Node && panelRef.current?.contains(t)) return;
      placePanel();
    };
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [isMobile, placePanel]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const t = event.target as Node | null;
      if (panelRef.current && t && panelRef.current.contains(t)) return;
      if (anchorEl && t && anchorEl.contains(t)) return;
      // The mobile backdrop dismisses on click; closing on pointerdown would
      // unmount it mid-tap and let the follow-up click hit content underneath.
      if (backdropRef.current && t && backdropRef.current.contains(t)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (creating && (tag === 'INPUT' || tag === 'TEXTAREA')) {
        event.stopPropagation();
        event.preventDefault();
        setCreating(false);
        setNewName('');
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    if (!isMobile) window.addEventListener('blur', onClose);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      if (!isMobile) window.removeEventListener('blur', onClose);
    };
  }, [isMobile, anchorEl, onClose, creating]);

  const addTo = async (coll: CollectionInfo) => {
    setBusy(coll.name);
    setError(null);
    try {
      await api.patchCollection(agent.id, coll.name, {
        item_add: { root: target.root, path: target.path },
      });
      // Keep the panel open so the user can add the same file to more
      // collections, and so the list can flip to "(added)" in place.
      onChanged();
    } catch (e: any) {
      setError(api.friendlyMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const createAndAdd = async () => {
    const name = newName.trim();
    if (!name) return;
    setBusy('__create__');
    setError(null);
    try {
      // Single POST with initial item — avoids orphan empty collection if a
      // follow-up patch would fail after create.
      await api.createCollection(agent.id, name, {
        root: target.root,
        path: target.path,
      });
      setCreating(false);
      setNewName('');
      onChanged();
    } catch (e: any) {
      setError(api.friendlyMessage(e));
    } finally {
      setBusy(null);
    }
  };

  if (!isMobile && !panelPos) return null;

  const targetLabel = `${target.root}${target.path}`;

  return (
    <>
      {isMobile && (
        <div
          ref={backdropRef}
          style={styles.backdrop}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }}
          data-testid="collection-picker-backdrop"
          aria-hidden
        />
      )}
      <div
        ref={panelRef}
        style={
          isMobile
            ? styles.sheet
            : {
                ...styles.panel,
                top: panelPos?.top,
                bottom: panelPos?.bottom,
                left: panelPos?.left,
                maxHeight: panelPos?.maxHeight,
              }
        }
        role="dialog"
        aria-label="Add to collection"
        aria-modal={isMobile || undefined}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setHovered(null);
        }}
      >
        {isMobile && <div style={styles.grabber} aria-hidden />}
        <div style={{ ...styles.header, ...(isMobile ? styles.headerMobile : null) }}>
          <span>Add to collection</span>
          <button
            type="button"
            onClick={onClose}
            style={styles.closeBtn}
            aria-label="Close"
            title="Close"
          >
            <IconClose />
          </button>
        </div>
        <div style={styles.targetPath} title={targetLabel}>
          {targetLabel}
        </div>
        {error && (
          <div style={styles.error}>{error}</div>
        )}
        <div style={styles.list}>
          {collections.length === 0 && !creating && (
            <div style={styles.empty}>No collections yet</div>
          )}
          {collections.map((coll) => {
            const already = coll.items.some(
              (i) => i.root === target.root && i.path === target.path,
            );
            return (
              <button
                key={coll.name}
                type="button"
                disabled={!!busy || already}
                style={{
                  ...menuListItemStyle({ selected: false, hovered: hovered === coll.name }),
                  ...(isMobile ? styles.mobileItem : null),
                  opacity: already ? 0.55 : 1,
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') setHovered(coll.name);
                }}
                onClick={() => addTo(coll)}
              >
                <span style={styles.itemTitleRow}>
                  <span style={menuList.itemTitle}>
                    {busy === coll.name ? 'Adding…' : coll.name}
                    {already ? ' (added)' : ''}
                  </span>
                  {already && (
                    <span style={styles.addedCheck} aria-hidden>
                      <IconCheck style={{ width: 13, height: 13 }} />
                    </span>
                  )}
                </span>
                <span style={menuListSubStyle(false)}>
                  {coll.items.length} item{coll.items.length === 1 ? '' : 's'}
                </span>
              </button>
            );
          })}
        </div>
        {creating ? (
          <div style={styles.createRow}>
            <TextInput compact={isMobile}
              frameStyle={{ flex: 1, height: toolbarHeight, fontSize: 12, background: c.bgSubtle }}
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  createAndAdd();
                }
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  e.preventDefault();
                  setCreating(false);
                  setNewName('');
                }
              }}
              placeholder="Collection name"
              style={styles.input}
            />
            <button
              type="button"
              disabled={!!busy || !newName.trim()}
              onClick={createAndAdd}
              style={isMobile ? { ...styles.smallBtn, ...styles.mobileAdd } : styles.smallBtn}
            >
              {busy === '__create__' ? '…' : 'Add'}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!!busy}
            style={{ ...styles.smallBtn, ...styles.newBtn }}
            onClick={() => setCreating(true)}
          >
            New collection…
          </button>
        )}
      </div>
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 1990,
    background: c.bgOverlay,
  },
  sheet: {
    position: 'fixed',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2000,
    maxWidth: 520,
    margin: '0 auto',
    maxHeight: 'min(75dvh, 480px)',
    background: c.surface,
    borderTopLeftRadius: radius.lg + 4,
    borderTopRightRadius: radius.lg + 4,
    boxShadow: shadow.lg,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    fontFamily: font.sans,
    paddingBottom: 'env(safe-area-inset-bottom, 0px)',
  },
  grabber: {
    alignSelf: 'center',
    width: 32,
    height: 4,
    borderRadius: radius.pill,
    background: c.border,
    marginTop: 8,
    marginBottom: 2,
    flexShrink: 0,
  },
  panel: {
    ...menuList.panel,
    position: 'fixed',
    zIndex: 2000,
    width: PANEL_WIDTH,
    maxWidth: `min(${PANEL_WIDTH}px, calc(100vw - 16px))`,
    padding: 0,
    gap: 0,
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: font.sans,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '8px 8px 4px 12px',
    flexShrink: 0,
    fontSize: 12,
    fontWeight: 600,
    color: c.textSecondary,
  },
  headerMobile: {
    padding: '6px 10px 4px 14px',
  },
  mobileItem: {
    padding: '8px 10px',
  },
  itemTitleRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    width: '100%',
    minWidth: 0,
  },
  addedCheck: {
    display: 'inline-flex',
    alignItems: 'center',
    color: c.accent,
    flexShrink: 0,
  },
  closeBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 22,
    height: 22,
    padding: 0,
    border: 'none',
    borderRadius: 4,
    background: 'transparent',
    color: c.textMuted,
    cursor: 'pointer',
    flexShrink: 0,
  },
  targetPath: {
    padding: '0 12px 8px',
    fontSize: 11,
    fontFamily: font.mono,
    color: c.textSecondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flexShrink: 0,
    borderBottom: `1px solid ${c.borderSubtle}`,
  },
  error: {
    fontSize: 11,
    color: c.danger,
    padding: '6px 12px 0',
    flexShrink: 0,
  },
  list: {
    padding: 4,
    overflowY: 'auto',
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  empty: {
    fontSize: 12,
    color: c.textMuted,
    padding: '6px 8px',
  },
  createRow: {
    display: 'flex',
    gap: 4,
    padding: '6px 8px 8px',
    flexShrink: 0,
    borderTop: `1px solid ${c.borderSubtle}`,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    padding: '4px 6px',
    borderRadius: 4,
    border: `1px solid ${c.border}`,
    background: c.bgSubtle,
    color: c.text,
    fontFamily: font.sans,
  },
  smallBtn: {
    padding: '4px 8px',
    borderRadius: 4,
    border: `1px solid ${c.border}`,
    background: c.bgSubtle,
    color: c.text,
    cursor: 'pointer',
    fontSize: 12,
    fontFamily: font.sans,
    flexShrink: 0,
  },
  mobileAdd: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    height: toolbarHeight, borderRadius: radius.sm, padding: '0 8px',
  },
  newBtn: {
    margin: '0 8px 8px',
    width: 'calc(100% - 16px)',
  },
};
