import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type { FsEntry } from '../api/client';
import { c, font, menuList, radius, shadow } from '../theme';
import { FileDownloadLink } from './FileDownloadLink';
import { formatDate, formatSize, getEntryIcon } from './fileListShared';
import { IconClose } from './icons';

export type FileRowMenuAction =
  | {
      kind: 'button';
      id: string;
      label: string;
      icon: ReactNode;
      active?: boolean;
      success?: boolean;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      kind: 'download';
      id: string;
      label: string;
      icon: ReactNode;
      agentId: string;
      root: string;
      path: string;
      onAfterClick?: () => void;
    };

export interface FileRowActionMenuProps {
  entry: FsEntry;
  fullPath: string;
  isMobile: boolean;
  anchorEl?: HTMLElement | null;
  anchorPoint?: { x: number; y: number } | null;
  actions: FileRowMenuAction[];
  error?: string | null;
  onClose: () => void;
}

const POPOVER_WIDTH = 248;
const VIEWPORT_MARGIN = 8;

type PopoverPos = {
  top?: number;
  bottom?: number;
  left: number;
};

function computePopoverPos(
  anchorEl?: HTMLElement | null,
  anchorPoint?: { x: number; y: number } | null,
): PopoverPos | null {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - POPOVER_WIDTH - VIEWPORT_MARGIN);

  if (anchorEl && anchorEl.isConnected) {
    const rect = anchorEl.getBoundingClientRect();
    const gap = 4;
    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - VIEWPORT_MARGIN;
    const openBelow = spaceBelow >= 180 || spaceBelow >= spaceAbove;
    // Align popover right edge with trailing button so it doesn't jut off-screen.
    const desiredLeft = rect.right - POPOVER_WIDTH;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(desiredLeft, maxLeft));
    return openBelow
      ? { top: rect.bottom + gap, left }
      : { bottom: vh - rect.top + gap, left };
  }

  if (anchorPoint) {
    const spaceBelow = vh - anchorPoint.y - VIEWPORT_MARGIN;
    const spaceAbove = anchorPoint.y - VIEWPORT_MARGIN;
    const openBelow = spaceBelow >= 180 || spaceBelow >= spaceAbove;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(anchorPoint.x, maxLeft));
    return openBelow
      ? { top: Math.max(VIEWPORT_MARGIN, anchorPoint.y + 4), left }
      : { bottom: Math.max(VIEWPORT_MARGIN, vh - anchorPoint.y + 4), left };
  }

  return null;
}

/**
 * Compact, touch-friendly contextual action menu for a file/folder row.
 * - Mobile: clean bottom sheet with dimmed backdrop, full filename + metadata
 *   (size & full timestamp are hidden in the narrow table), and crisp actions.
 * - Tablet / desktop: anchored popover matching `menuList` tokens.
 */
export function FileRowActionMenu({
  entry,
  fullPath,
  isMobile,
  anchorEl,
  anchorPoint,
  actions,
  error,
  onClose,
}: FileRowActionMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [popoverPos, setPopoverPos] = useState<PopoverPos | null>(() =>
    isMobile ? null : computePopoverPos(anchorEl, anchorPoint),
  );

  const reposition = useCallback(() => {
    if (isMobile) return;
    const next = computePopoverPos(anchorEl, anchorPoint);
    if (!next) {
      onClose();
      return;
    }
    setPopoverPos(next);
  }, [isMobile, anchorEl, anchorPoint, onClose]);

  useLayoutEffect(() => {
    if (!isMobile) reposition();
  }, [isMobile, reposition]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (panelRef.current && target && panelRef.current.contains(target)) return;
      if (anchorEl && target && anchorEl.contains(target)) return;
      // The mobile backdrop dismisses on click (after pointerup). Closing on
      // pointerdown would unmount it mid-tap, so the follow-up click could
      // land on the file row underneath instead of being swallowed.
      if (backdropRef.current && target && backdropRef.current.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onClose);

    if (!isMobile) {
      const onScroll = (event: Event) => {
        const target = event.target;
        if (target instanceof Node && panelRef.current?.contains(target)) return;
        onClose();
      };
      window.addEventListener('resize', reposition);
      window.addEventListener('scroll', onScroll, true);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', onClose);
        window.removeEventListener('resize', reposition);
        window.removeEventListener('scroll', onScroll, true);
      };
    }

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onClose);
    };
  }, [isMobile, anchorEl, onClose, reposition]);

  if (!isMobile && !popoverPos) return null;

  const metaParts: string[] = [];
  if (entry.entry_type === 'directory') {
    metaParts.push('Folder');
  } else if (entry.size !== null) {
    metaParts.push(formatSize(entry.size));
  }
  if (entry.modified && Number.isFinite(Date.parse(entry.modified))) {
    metaParts.push(formatDate(entry.modified));
  }
  const metaLabel = metaParts.join(', ');

  const itemStyle = (opts: {
    hovered?: boolean;
    active?: boolean;
    success?: boolean;
    danger?: boolean;
    disabled?: boolean;
  }): CSSProperties => ({
    ...styles.actionItem,
    ...(isMobile ? styles.actionItemMobile : null),
    ...(opts.hovered && !opts.disabled ? styles.actionItemHover : null),
    ...(opts.active ? styles.actionItemActive : null),
    ...(opts.success ? styles.actionItemSuccess : null),
    ...(opts.danger ? styles.actionItemDanger : null),
    ...(opts.disabled ? styles.actionItemDisabled : null),
  });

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
          data-testid="row-action-menu-backdrop"
          aria-hidden
        />
      )}
      <div
        ref={panelRef}
        role="menu"
        aria-label={`Actions for ${entry.name}`}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setHoveredId(null);
        }}
        style={
          isMobile
            ? styles.sheet
            : {
                ...styles.popover,
                top: popoverPos?.top,
                bottom: popoverPos?.bottom,
                left: popoverPos?.left,
              }
        }
      >
        {isMobile && <div style={styles.grabber} aria-hidden />}

        <div style={{ ...styles.header, ...(isMobile ? styles.headerMobile : null) }}>
          <span style={styles.headerIcon} aria-hidden>
            {getEntryIcon(entry)}
          </span>
          <div style={styles.headerText}>
            <div style={styles.headerName} title={entry.name}>
              {entry.name}
            </div>
            {metaLabel && <div style={styles.headerMeta}>{metaLabel}</div>}
          </div>
          {isMobile && (
            <button
              type="button"
              onClick={onClose}
              style={styles.closeBtn}
              aria-label="Close menu"
              title="Close"
            >
              <IconClose style={{ width: 15, height: 15 }} />
            </button>
          )}
        </div>

        <div style={styles.pathLine} title={fullPath}>
          {fullPath}
        </div>

        {error && (
          <div style={styles.error} role="alert">
            {error}
          </div>
        )}

        <div style={styles.actionList}>
          {actions.map((action) => {
            const hovered = hoveredId === action.id;
            if (action.kind === 'download') {
              return (
                <div
                  key={action.id}
                  onPointerEnter={(e) => {
                    if (e.pointerType === 'mouse') setHoveredId(action.id);
                  }}
                >
                  <FileDownloadLink
                    agentId={action.agentId}
                    root={action.root}
                    path={action.path}
                    style={itemStyle({ hovered })}
                    role="menuitem"
                    aria-label={action.label}
                    onTriggered={action.onAfterClick}
                  >
                    <span style={styles.actionIcon} aria-hidden>
                      {action.icon}
                    </span>
                    <span style={styles.actionLabel}>{action.label}</span>
                  </FileDownloadLink>
                </div>
              );
            }
            return (
              <button
                key={action.id}
                type="button"
                role="menuitem"
                disabled={action.disabled}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') setHoveredId(action.id);
                }}
                onClick={() => {
                  if (!action.disabled) action.onSelect();
                }}
                style={itemStyle({
                  hovered,
                  active: action.active,
                  success: action.success,
                  danger: action.danger,
                  disabled: action.disabled,
                })}
              >
                <span style={styles.actionIcon} aria-hidden>
                  {action.icon}
                </span>
                <span style={styles.actionLabel}>{action.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

const styles: Record<string, CSSProperties> = {
  // Above mobile tree drawer (310) & date filter (330), below CollectionPicker (2000).
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 390,
    background: c.bgOverlay,
  },
  sheet: {
    position: 'fixed',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 400,
    background: c.surface,
    borderTopLeftRadius: radius.lg + 4,
    borderTopRightRadius: radius.lg + 4,
    boxShadow: shadow.lg,
    display: 'flex',
    flexDirection: 'column',
    maxWidth: 520,
    margin: '0 auto',
    fontFamily: font.sans,
    paddingBottom: 'env(safe-area-inset-bottom, 0px)',
    overflow: 'hidden',
  },
  grabber: {
    alignSelf: 'center',
    width: 32,
    height: 4,
    borderRadius: radius.pill,
    background: c.border,
    marginTop: 8,
    marginBottom: 4,
    flexShrink: 0,
  },
  popover: {
    ...menuList.panel,
    position: 'fixed',
    zIndex: 410,
    width: POPOVER_WIDTH,
    maxWidth: `min(${POPOVER_WIDTH}px, calc(100vw - 16px))`,
    padding: 0,
    gap: 0,
    overflow: 'hidden',
    fontFamily: font.sans,
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    padding: '8px 10px 4px',
    minWidth: 0,
  },
  headerMobile: {
    padding: '6px 12px 4px 14px',
    alignItems: 'center',
  },
  headerIcon: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 20,
    marginTop: 1,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
  },
  headerName: {
    fontSize: 13,
    fontWeight: 600,
    color: c.text,
    lineHeight: 1.3,
    wordBreak: 'break-word',
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
  headerMeta: {
    fontSize: 11,
    color: c.textMuted,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.25,
  },
  closeBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 26,
    height: 26,
    padding: 0,
    border: 'none',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.textMuted,
    cursor: 'pointer',
    flexShrink: 0,
  },
  pathLine: {
    padding: '2px 12px 8px',
    fontSize: 11,
    fontFamily: font.mono,
    color: c.textMuted,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    borderBottom: `1px solid ${c.borderSubtle}`,
    userSelect: 'text',
    WebkitUserSelect: 'text',
  },
  error: {
    fontSize: 11.5,
    color: c.danger,
    background: c.dangerBg,
    padding: '6px 12px',
    borderBottom: `1px solid ${c.borderSubtle}`,
  },
  actionList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    padding: 6,
  },
  actionItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    width: '100%',
    padding: '7px 10px',
    border: 'none',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.text,
    fontSize: 13,
    fontWeight: 500,
    fontFamily: font.sans,
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  actionItemMobile: {
    padding: '9px 12px',
    fontSize: 13.5,
    borderRadius: radius.md,
  },
  actionItemHover: {
    background: c.bgMuted,
  },
  actionItemActive: {
    color: c.accent,
  },
  actionItemSuccess: {
    color: c.success,
    background: c.successBg,
  },
  actionItemDanger: {
    color: c.danger,
  },
  actionItemDisabled: {
    opacity: 0.45,
    cursor: 'not-allowed',
  },
  actionIcon: {
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 16,
    height: 16,
    color: 'inherit',
    opacity: 0.85,
  },
  actionLabel: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
};
