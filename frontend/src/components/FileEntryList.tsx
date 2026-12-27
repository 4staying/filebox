import { usePreviewFileDrag, type FileDragScope, type DropSide } from './previewFileDrag';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { FixedSizeList, type ListChildComponentProps } from 'react-window';
import type { FsEntry } from '../api/client';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { c, font } from '../theme';
import { useIsMobile } from '../state/useIsMobile';
import { useIsCoarsePointer } from '../state/useTouchDevice';
import {
  FILE_LIST_ROW_HEIGHT_DESKTOP,
  FILE_LIST_ROW_HEIGHT_MOBILE,
  fileListStyles,
  formatDate,
  formatDateShort,
  formatSize,
  getEntryIcon,
  isRecentlyModified,
  useFileListLayout,
  type FileListSortKey,
} from './fileListShared';
import { FileRowActionMenu, type FileRowMenuAction } from './FileRowActionMenu';
import { IconCheck, IconClipboard, IconMoreVertical } from './icons';

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_SLOP = 8;

export interface RowMenuTrigger {
  anchorEl?: HTMLElement | null;
  point?: { x: number; y: number };
}

export interface FileEntryListRowModel {
  entry: FsEntry;
  /** Clipboard + tooltip path (root + relative path for collections). */
  fullPath: string;
  rootLabel?: string;
  /** Missing/unopenable rows — same affordance as denied (dimmed, no click). */
  unavailable?: boolean;
  /** Caller-specific payload (e.g. CollectionItem). */
  data?: unknown;
}

export interface FileEntryListProps {
  rows: FileEntryListRowModel[];
  sortBy: FileListSortKey;
  sortAsc: boolean;
  onToggleSort: (key: FileListSortKey) => void;
  showRootColumn?: boolean;
  emptyMessage?: string;
  dragScope?: FileDragScope;
  onRowClick: (row: FileEntryListRowModel, index: number, keep?: boolean, side?: DropSide) => void;
  /** Extra icon buttons in the name cell on hover, before "Copy full path". */
  renderNameHoverActions?: (row: FileEntryListRowModel, index: number) => ReactNode;
  /** Contextual actions for touch `⋯` button, long-press, and right-click menus. */
  getRowMenuActions?: (
    row: FileEntryListRowModel,
    ctx: { copyPath: () => void; copied: boolean; close: () => void },
  ) => FileRowMenuAction[];
  /** When true, hover actions stay visible on denied/missing rows (e.g. collection remove). */
  allowHoverActionsWhenBlocked?: boolean;
}

function useRecentEntryClock(entries: FsEntry[]) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    setNowMs(Date.now());
  }, [entries]);
  const hasRecent = useMemo(
    () => entries.some((e) => isRecentlyModified(e.modified, nowMs)),
    [entries, nowMs],
  );
  useEffect(() => {
    if (!hasRecent) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [hasRecent]);
  return nowMs;
}

function CopyPathButton({
  copied,
  onCopy,
}: {
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onCopy();
      }}
      style={{
        ...fileListStyles.copyNameBtn,
        ...(copied ? { color: c.success } : null),
      }}
      title={copied ? 'Copied!' : 'Copy full path'}
    >
      {copied ? (
        <svg style={{ display: 'block' }} width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      ) : (
        <svg style={{ display: 'block' }} width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="3" y="4" width="9" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.3"/>
          <path d="M5.5 4V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
          <path d="M6 8h4M6 10.5h2.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"/>
        </svg>
      )}
    </button>
  );
}

export interface FileEntryListRowProps {
  style: CSSProperties;
  index: number;
  row: FileEntryListRowModel;
  isHovered: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  dragScope?: FileDragScope;
  onClick: (keep: boolean, side?: DropSide) => void;
  gridTemplateColumns: string;
  hoverNamePad: number;
  isMobile: boolean;
  nowMs: number;
  showRootColumn: boolean;
  showSizeColumn: boolean;
  copiedPath: string | null;
  copyToClipboard: (text: string, label: string) => void;
  nameAlignRight?: boolean;
  fileNameSerif?: boolean;
  renderNameHoverActions?: (row: FileEntryListRowModel, index: number) => ReactNode;
  allowHoverActionsWhenBlocked?: boolean;
  /** Reserve and render the trailing `⋯` trigger (mobile & coarse-pointer tablets). */
  showMenuColumn?: boolean;
  /** Also include a compact `⋯` trigger inside desktop mouse hover actions. */
  showHoverMenuButton?: boolean;
  /** True while this row's action menu is currently open. */
  menuActive?: boolean;
  /** Open the contextual row menu (via `⋯`, touch long-press, or right-click). */
  onOpenRowMenu?: (trigger: RowMenuTrigger) => void;
}

/** Single file row — shared by FileBrowser and Collections. */
export function FileEntryListRow({
  style,
  index,
  row,
  isHovered,
  onMouseEnter,
  onMouseLeave,
  onClick,
  dragScope,
  gridTemplateColumns,
  hoverNamePad,
  isMobile,
  nowMs,
  showRootColumn,
  showSizeColumn,
  copiedPath,
  copyToClipboard,
  nameAlignRight = false,
  fileNameSerif = false,
  renderNameHoverActions,
  allowHoverActionsWhenBlocked = false,
  showMenuColumn = false,
  showHoverMenuButton = false,
  menuActive = false,
  onOpenRowMenu,
}: FileEntryListRowProps) {
  const { entry, fullPath, rootLabel, unavailable } = row;
  const blocked = entry.denied || unavailable;
  const { startDrag, captureClick } = usePreviewFileDrag(dragScope, !isMobile && !blocked && entry.entry_type === 'file' ? fullPath : null);
  const isRecent = !blocked && isRecentlyModified(entry.modified, nowMs);
  const copyLabel = `path-${index}`;
  const canOpenMenu = !!onOpenRowMenu && (!blocked || allowHoverActionsWhenBlocked);
  // Desktop mouse keeps instant 1-click hover actions (and stays mounted while
  // its anchored `⋯` menu is open); touch/mobile uses the dedicated trailing column.
  const showHoverActions = !showMenuColumn && (isHovered || menuActive) && (!blocked || allowHoverActionsWhenBlocked);
  const actionsAtEnd = showHoverActions && hoverNamePad === 0;
  const nameHoverPad = showHoverActions ? hoverNamePad : 0;
  const interactiveBlocked = blocked && !allowHoverActionsWhenBlocked;

  const pressRef = useRef<{
    timer: number | null;
    startX: number;
    startY: number;
    pointerId: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const cancelLongPress = useCallback(() => {
    const p = pressRef.current;
    if (p?.timer != null) window.clearTimeout(p.timer);
    pressRef.current = null;
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  return (
    <div
      style={{
        ...style,
        ...fileListStyles.entry,
        gridTemplateColumns,
        ...((isHovered || menuActive) ? fileListStyles.entryHover : {}),
        opacity: blocked ? 0.4 : 1,
        cursor: interactiveBlocked ? 'not-allowed' : 'pointer',
      }}
      onPointerDownCapture={event => startDrag(event, entry.name, side => onClick(false, side))}
      onClickCapture={captureClick}
      onClick={event => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        onClick(event.detail >= 2);
      }}
      onContextMenu={(e) => {
        if (!canOpenMenu) return;
        e.preventDefault();
        onOpenRowMenu({ point: { x: e.clientX, y: e.clientY } });
      }}
      onPointerDown={(e) => {
        suppressClickRef.current = false;
        if (!canOpenMenu || e.pointerType !== 'touch') return;
        cancelLongPress();
        const startX = e.clientX;
        const startY = e.clientY;
        const pointerId = e.pointerId;
        const timer = window.setTimeout(() => {
          pressRef.current = null;
          suppressClickRef.current = true;
          try { navigator.vibrate?.(10); } catch { /* ignore */ }
          onOpenRowMenu({ point: { x: startX, y: startY } });
        }, LONG_PRESS_MS);
        pressRef.current = { timer, startX, startY, pointerId };
      }}
      onPointerMove={(e) => {
        // A loading viewer can disappear between the last drop and the
        // return to this row, leaving React without a matching pointerenter.
        if (!isHovered && e.pointerType === 'mouse' && !e.buttons) onMouseEnter();
        const p = pressRef.current;
        if (!p || e.pointerId !== p.pointerId) return;
        if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) > LONG_PRESS_MOVE_SLOP) {
          cancelLongPress();
        }
      }}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') onMouseEnter();
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') onMouseLeave();
      }}
    >
      <span style={fileListStyles.icon}>{getEntryIcon(entry)}</span>
      <div style={{
        ...fileListStyles.entryNameCell,
        ...(actionsAtEnd ? { position: 'static', overflow: 'visible' } : null),
      }}>
        <span
          style={{
            ...fileListStyles.entryName,
            fontFamily: fileNameSerif ? font.serif : font.sans,
            ...(nameAlignRight ? { direction: 'rtl', textAlign: 'right' } : {}),
            ...(nameHoverPad ? { paddingRight: nameHoverPad } : {}),
          }}
          title={fullPath}
        >
          {nameAlignRight ? <bdi dir="ltr">{entry.name}</bdi> : entry.name}
        </span>
        {entry.denied && <span style={fileListStyles.deniedBadge}>denied</span>}
        {unavailable && !entry.denied && (
          <span style={fileListStyles.deniedBadge}>missing</span>
        )}
        {showHoverActions && (
          <span style={{
            ...fileListStyles.entryNameHoverActions,
            ...(actionsAtEnd ? { right: 12, background: c.bgMuted, zIndex: 1 } : null),
          }}>
            {renderNameHoverActions?.(row, index)}
            <CopyPathButton
              copied={copiedPath === copyLabel}
              onCopy={() => copyToClipboard(fullPath, copyLabel)}
            />
            {showHoverMenuButton && canOpenMenu && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenRowMenu({ anchorEl: e.currentTarget });
                }}
                style={{
                  ...fileListStyles.copyNameBtn,
                  ...(menuActive ? { color: c.accent, background: c.accentBg } : null),
                }}
                aria-label={`Actions for ${entry.name}`}
                aria-haspopup="menu"
                aria-expanded={menuActive || undefined}
                title="More actions"
              >
                <IconMoreVertical style={{ width: 14, height: 14 }} />
              </button>
            )}
          </span>
        )}
      </div>
      {showRootColumn && (
        <span style={{ ...fileListStyles.entrySource, visibility: actionsAtEnd ? 'hidden' : undefined }} title={rootLabel ?? undefined}>
          {rootLabel ?? '—'}
        </span>
      )}
      <span
        style={{
          ...(isMobile ? fileListStyles.entryDateMobile : fileListStyles.entryDate),
          visibility: actionsAtEnd ? 'hidden' : undefined,
          ...(entry.modified && isRecent ? fileListStyles.entryDateRecent : {}),
        }}
        title={
          entry.modified
            ? (isMobile ? formatDateShort(entry.modified) : formatDate(entry.modified))
            : undefined
        }
      >
        {entry.modified
          ? (isMobile ? formatDateShort(entry.modified) : formatDate(entry.modified))
          : '—'}
      </span>
      {!isMobile && showSizeColumn && (
        <span
          style={{ ...fileListStyles.entryMeta, visibility: actionsAtEnd ? 'hidden' : undefined }}
          title={entry.size !== null ? formatSize(entry.size) : undefined}
        >
          {entry.size !== null ? formatSize(entry.size) : '—'}
        </span>
      )}
      {showMenuColumn && (
        canOpenMenu ? (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenRowMenu({ anchorEl: e.currentTarget });
            }}
            style={{
              ...fileListStyles.rowMenuBtn,
              ...(menuActive ? { color: c.accent, background: c.accentBg } : null),
            }}
            aria-label={`Actions for ${entry.name}`}
            aria-haspopup="menu"
            aria-expanded={menuActive || undefined}
            title="More actions"
          >
            <IconMoreVertical style={{ width: 14, height: 14 }} />
          </button>
        ) : (
          <span />
        )
      )}
    </div>
  );
}

interface RowItemData {
  rows: FileEntryListRowModel[];
  hoveredIdx: number | null;
  setHoveredIdx: (idx: number | null) => void;
  gridTemplateColumns: string;
  hoverNamePad: number;
  isMobile: boolean;
  nowMs: number;
  showRootColumn: boolean;
  showSizeColumn: boolean;
  copiedPath: string | null;
  copyToClipboard: (text: string, label: string) => void;
  dragScope?: FileDragScope;
  onRowClick: (row: FileEntryListRowModel, index: number, keep?: boolean, side?: DropSide) => void;
  renderNameHoverActions?: (row: FileEntryListRowModel, index: number) => ReactNode;
  allowHoverActionsWhenBlocked?: boolean;
  showMenuColumn: boolean;
  activeMenuFullPath: string | null;
  onOpenRowMenu: (row: FileEntryListRowModel, index: number, trigger: RowMenuTrigger) => void;
}

const VirtualRow = ({ index, style, data }: ListChildComponentProps<RowItemData>) => {
  const {
    rows,
    hoveredIdx,
    setHoveredIdx,
    gridTemplateColumns,
    hoverNamePad,
    isMobile,
    nowMs,
    showRootColumn,
    showSizeColumn,
    copiedPath,
    copyToClipboard,
    onRowClick,
    dragScope,
    renderNameHoverActions,
    allowHoverActionsWhenBlocked,
    showMenuColumn,
    activeMenuFullPath,
    onOpenRowMenu,
  } = data;
  const row = rows[index];
  const blocked = row.entry.denied || row.unavailable;

  return (
    <FileEntryListRow
      style={style}
      index={index}
      row={row}
      isHovered={hoveredIdx === index}
      onMouseEnter={() => setHoveredIdx(index)}
      onMouseLeave={() => setHoveredIdx(null)}
      dragScope={dragScope}
      onClick={(keep, side) => {
        if (!blocked) onRowClick(row, index, keep, side);
      }}
      gridTemplateColumns={gridTemplateColumns}
      hoverNamePad={hoverNamePad}
      isMobile={isMobile}
      nowMs={nowMs}
      showRootColumn={showRootColumn}
      showSizeColumn={showSizeColumn}
      copiedPath={copiedPath}
      copyToClipboard={copyToClipboard}
      renderNameHoverActions={renderNameHoverActions}
      allowHoverActionsWhenBlocked={allowHoverActionsWhenBlocked}
      showMenuColumn={showMenuColumn}
      menuActive={activeMenuFullPath === row.fullPath}
      onOpenRowMenu={(trigger) => onOpenRowMenu(row, index, trigger)}
    />
  );
};

export function FileEntryList({
  rows,
  sortBy,
  sortAsc,
  onToggleSort,
  showRootColumn = false,
  emptyMessage = 'Empty',
  onRowClick,
  dragScope,
  renderNameHoverActions,
  getRowMenuActions,
  allowHoverActionsWhenBlocked = false,
}: FileEntryListProps) {
  const isMobile = useIsMobile();
  const isCoarsePointer = useIsCoarsePointer();
  const showMenuColumn = isMobile || isCoarsePointer;
  const rowHeight = isMobile ? FILE_LIST_ROW_HEIGHT_MOBILE : FILE_LIST_ROW_HEIGHT_DESKTOP;
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { copiedPath, copyToClipboard } = useCopyToClipboard();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [openMenu, setOpenMenu] = useState<{
    row: FileEntryListRowModel;
    index: number;
    anchorEl?: HTMLElement | null;
    point?: { x: number; y: number };
  } | null>(null);
  const [menuCopied, setMenuCopied] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const menuSessionRef = useRef(0);

  const closeMenu = useCallback(() => {
    menuSessionRef.current += 1;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setOpenMenu(null);
    setMenuCopied(false);
    setMenuError(null);
  }, []);

  // Only close the open row menu if its item was removed from the list;
  // background metadata probes replace `rows` and must not dismiss an open menu.
  useEffect(() => {
    if (!openMenu) return;
    if (!rows.some((r) => r.fullPath === openMenu.row.fullPath)) {
      closeMenu();
    }
  }, [rows, openMenu, closeMenu]);

  useEffect(() => closeMenu, [closeMenu]);

  const handleOpenRowMenu = useCallback(
    (row: FileEntryListRowModel, index: number, trigger: RowMenuTrigger) => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      menuSessionRef.current += 1;
      setMenuCopied(false);
      setMenuError(null);
      setOpenMenu((prev) => {
        if (prev && trigger.anchorEl && prev.anchorEl === trigger.anchorEl) {
          return null;
        }
        return { row, index, anchorEl: trigger.anchorEl, point: trigger.point };
      });
    },
    [],
  );

  const entries = useMemo(() => rows.map((r) => r.entry), [rows]);
  const nowMs = useRecentEntryClock(entries);
  const extraHoverActions = renderNameHoverActions ? 2 : 0;
  const {
    gridTemplateColumns,
    bodyHeight,
    padRight,
    outerElementType,
    hoverNamePad,
    showRootColumn: layoutShowRoot,
    showSizeColumn: layoutShowSize,
  } = useFileListLayout(panelRef, {
    showRootColumn,
    isMobile,
    rows,
    hasRows: rows.length > 0,
    extraHoverActions,
    showMenuColumn,
  }, bodyRef);

  const sortIndicator = (key: FileListSortKey) => {
    if (sortBy !== key) return '';
    return sortAsc ? ' ↑' : ' ↓';
  };

  const rowItemData = useMemo<RowItemData>(
    () => ({
      rows,
      hoveredIdx,
      setHoveredIdx,
      gridTemplateColumns,
      hoverNamePad,
      isMobile,
      nowMs,
      showRootColumn: layoutShowRoot,
      showSizeColumn: layoutShowSize,
      copiedPath,
      copyToClipboard,
      onRowClick,
      dragScope,
      renderNameHoverActions,
      allowHoverActionsWhenBlocked,
      showMenuColumn,
      activeMenuFullPath: openMenu?.row.fullPath ?? null,
      onOpenRowMenu: handleOpenRowMenu,
    }),
    [
      rows, hoveredIdx, gridTemplateColumns, hoverNamePad, isMobile, nowMs,
      layoutShowRoot, layoutShowSize,
      copiedPath, copyToClipboard, onRowClick, dragScope, renderNameHoverActions,
      allowHoverActionsWhenBlocked, showMenuColumn, openMenu?.row.fullPath, handleOpenRowMenu,
    ],
  );

  const menuActions = useMemo<FileRowMenuAction[]>(() => {
    if (!openMenu) return [];
    const copyPath = () => {
      const session = menuSessionRef.current;
      setMenuError(null);
      void copyToClipboard(openMenu.row.fullPath, `menu-${openMenu.index}`).then((ok) => {
        if (menuSessionRef.current !== session) return;
        if (!ok) {
          setMenuError('Could not copy path to clipboard.');
          return;
        }
        setMenuCopied(true);
        closeTimerRef.current = window.setTimeout(closeMenu, 450);
      });
    };
    if (getRowMenuActions) {
      return getRowMenuActions(openMenu.row, { copyPath, copied: menuCopied, close: closeMenu });
    }
    return [
      {
        kind: 'button',
        id: 'copy',
        label: menuCopied ? 'Copied full path' : 'Copy full path',
        icon: menuCopied
          ? <IconCheck style={{ width: 15, height: 15 }} />
          : <IconClipboard style={{ width: 15, height: 15 }} />,
        success: menuCopied,
        onSelect: copyPath,
      },
    ];
  }, [openMenu, copyToClipboard, closeMenu, getRowMenuActions, menuCopied]);

  return (
    <div ref={panelRef} style={{ ...fileListStyles.listContainer, flex: 1, minHeight: 0 }}>
      <div style={{
        ...fileListStyles.colHeader,
        gridTemplateColumns,
        paddingRight: 12 + padRight,
      }}>
        <span style={fileListStyles.colIcon} />
        <span
          style={{ ...fileListStyles.colName, cursor: 'pointer' }}
          onClick={() => onToggleSort('name')}
        >
          Name{sortIndicator('name')}
        </span>
        {layoutShowRoot && (
          <span
            style={{ ...fileListStyles.colSource, cursor: 'pointer' }}
            onClick={() => onToggleSort('root')}
          >
            Root{sortIndicator('root')}
          </span>
        )}
        <span
          style={{ ...fileListStyles.colDate, cursor: 'pointer' }}
          onClick={() => onToggleSort('modified')}
        >
          Modified{sortIndicator('modified')}
        </span>
        {layoutShowSize && (
          <span
            style={{ ...fileListStyles.colSize, cursor: 'pointer' }}
            onClick={() => onToggleSort('size')}
          >
            Size{sortIndicator('size')}
          </span>
        )}
        {showMenuColumn && <span style={fileListStyles.colMenu} />}
      </div>
      <div ref={bodyRef} style={listBodyStyle}>
        {rows.length === 0 ? (
          <div style={fileListStyles.empty}>{emptyMessage}</div>
        ) : (
          <FixedSizeList
            height={bodyHeight}
            itemCount={rows.length}
            itemSize={rowHeight}
            itemData={rowItemData}
            width="100%"
            outerElementType={outerElementType}
          >
            {VirtualRow}
          </FixedSizeList>
        )}
      </div>
      {openMenu && menuActions.length > 0 && (
        <FileRowActionMenu
          entry={openMenu.row.entry}
          fullPath={openMenu.row.fullPath}
          isMobile={isMobile}
          anchorEl={openMenu.anchorEl}
          anchorPoint={openMenu.point}
          actions={menuActions}
          error={menuError}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

const listBodyStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
};
