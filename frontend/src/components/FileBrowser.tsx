import { type FileDragScope, type DropSide } from './previewFileDrag';
import { previewRowActions } from './previewRowActions';
import type { WorkspacePreview } from '../app/navigation';
import { onAgentRegistration } from '../state/agentReconnect';
import { rootIdentity } from '../state/rootIdentity';
import { useLatestRequest } from '../hooks/useLatestRequest';
import { listDirectory } from '../api/filesystem';
import { useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from 'react';
import { FixedSizeList as VList, type ListChildComponentProps } from 'react-window';
import * as api from '../api/client';
import { friendlyMessage } from '../api/client';
import { isRetryableError, retryAsync } from '../api/retry';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { useIsMobile } from '../state/useIsMobile';
import { useIsCoarsePointer } from '../state/useTouchDevice';
import { c, compactControl, radius, font, menuList, menuListItemStyle, menuListSubStyle } from '../theme';
import { TextInput } from './TextInput';
import { AddressBar } from './AddressBar';
import { DirectoryTree } from './DirectoryTree';
import {
  IconCheck,
  IconClipboard,
  IconCollection,
  IconDownload,
  IconPin,
  IconClose,
  IconRefresh,
} from './icons';
import { fullServerAddress } from './fullServerAddress';
import {
  DateFilterControl,
  EMPTY_DATE_FILTER,
  isCustomDateRangeInvalid,
  isDateFilterActive,
  matchesDateFilter,
  type DateFilterValue,
} from './DateFilterControl';
import { IconUpDir, isRecentlyModified, fileListStyles, useFileListLayout } from './fileListShared';
import { FileEntryListRow, type RowMenuTrigger } from './FileEntryList';
import { FileRowActionMenu, type FileRowMenuAction } from './FileRowActionMenu';

// ── Directory-tree resize splitter (desktop only) ──────────────────────────
// A 6px grab strip sitting to the right of the tree's border. Transparent at
// rest; a thin accent bar appears on hover or while dragging so the affordance
// is discoverable without cluttering the layout. The actual drag math lives in
// the parent (it owns the width + the window listeners); this is purely the
// hit target and its visual state. Double-click bubbles up to reset the width.
function TreeSplitter({ active, onStart, onReset }: {
  active: boolean;
  onStart: () => void;
  onReset: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const lit = active || hovered;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize the directory tree (double-click to reset)"
      style={styles.splitter}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        onStart();
      }}
      onDoubleClick={onReset}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHovered(false); }}
    >
      <div style={{ ...styles.splitterBar, background: lit ? c.accent : 'transparent' }} />
    </div>
  );
}

interface Props {
  agentId: string;
  active?: boolean;
  offline?: boolean;
  registrationId?: string;
  roots: api.RootInfo[];
  onFileSelect: WorkspacePreview['openFile'];
  canOpenOther?: boolean;
  // Fired whenever the visible file list changes — used by parent for keyboard navigation
  onEntriesChange?: (info: { root: string; path: string; entries: api.FsEntry[] }) => void;
  // Fired after a root's pinned_folders change so the parent (which owns the
  // agent list + SSE refresh) can refetch and propagate the new pins down.
  onRootsChange?: () => void;
  // ── Controlled navigation state ──
  // Files and Explorer share the position owned by useBrowsePosition.
  // Both lists stay mounted across view switches and responsive layout changes.
  selectedRoot: string | null;
  currentPath: string;
  // Apply a navigation (set both root + path together, atomically). The parent
  // implements this and also updates its path-memory map.
  onApplyNav: (root: string, path: string) => void;
  // Switch to a different root, restoring that root's remembered path. The
  // parent owns the path-memory map so only it knows the target path; the
  // root-selector dropdown calls this. Distinct from onApplyNav because the
  // child doesn't (and shouldn't) know the remembered path.
  onSwitchRoot: (root: string) => void;
  /** Open the collection picker for a file (root + full file path). */
  onAddToCollection?: (
    root: string,
    path: string,
    anchor?: HTMLElement | null,
    point?: { x: number; y: number } | null,
  ) => void;
}

type SortKey = 'name' | 'modified' | 'size';

const PAGE_LIMIT = 200;

function normalizePinPath(p: string) {
  let s = p.length > 1 && p.endsWith('/') ? p.replace(/\/+$/, '') : p;
  if (!s.startsWith('/')) s = '/' + s;
  return s;
}

export function FileBrowser({ agentId, active = true, offline = false, registrationId, roots, onFileSelect, canOpenOther = false, onEntriesChange, onRootsChange, selectedRoot, currentPath, onApplyNav, onSwitchRoot, onAddToCollection }: Props) {
  const isMobile = useIsMobile();
  const isCoarsePointer = useIsCoarsePointer();
  const showMenuColumn = isMobile || isCoarsePointer;
  const ROW_HEIGHT = isMobile ? 44 : 32;
  const { copiedPath, copyToClipboard } = useCopyToClipboard();

  const [entries, setEntries] = useState<api.FsEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Custom root-selector dropdown state. We hand-roll the dropdown instead of
  // using a native <select> so the panel can carry richer content per root
  // (path, status) and the trigger matches the toolbar's inline-style system.
  // `rootOpen` is whether the panel is shown; `rootRef` wraps trigger+panel so
  // the click-outside handler can tell "inside the selector" from "elsewhere".
  // Hover uses the shared `menuList` tokens (same as the preview tab picker).
  const [rootOpen, setRootOpen] = useState(false);
  const [hoveredRoot, setHoveredRoot] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [filterText, setFilterText] = useState('');
  // Client-side mtime filter (AND with the name filter). Operates on the
  // already-loaded page of entries — same scope as the name filter.
  // UI + range math live in DateFilterControl.
  const [dateFilter, setDateFilter] = useState<DateFilterValue>(EMPTY_DATE_FILTER);
  // Wall-clock used only for the "new" badge (mtime within 15 min). Ticks while
  // any loaded entry is still inside the window so badges clear without a
  // manual refresh; idle when nothing is recent.
  const [nowMs, setNowMs] = useState(() => Date.now());
  // When true, names stick to the right edge and OVERFLOW IS CLIPPED AT THE
  // FRONT (ellipsis on the left) so the suffix of long filenames stays
  // visible. Achieved with direction:rtl on the cell + <bdi dir="ltr"> on the
  // text. Plain text-align:right would still cut the suffix off, which is the
  // exact failure mode this toggle is meant to fix.
  const [nameAlignRight, setNameAlignRight] = useState<boolean>(() => {
    try { return localStorage.getItem('filebox.nameAlignRight') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('filebox.nameAlignRight', nameAlignRight ? '1' : '0'); } catch { /* ignore */ }
  }, [nameAlignRight]);
  // Optional serif rendering for filenames — when tired, a serif face reads
  // more distinctly than the default sans (different letter shapes break up
  // the "wall of similar names" effect). Affects filenames only; dates /
  // sizes stay sans so digits keep their alignment.
  const [fileNameSerif, setFileNameSerif] = useState<boolean>(() => {
    try { return localStorage.getItem('filebox.fileNameSerif') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('filebox.fileNameSerif', fileNameSerif ? '1' : '0'); } catch { /* ignore */ }
  }, [fileNameSerif]);
  // The list survives breakpoint changes. Only the desktop dock is persistent.
  const [desktopTreeOpen, setDesktopTreeOpen] = useState(() => {
    try { return localStorage.getItem('filebox.treeOpen') === '1'; }
    catch { return false; }
  });
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  if (!isMobile && mobileTreeOpen) setMobileTreeOpen(false);
  const treeOpen = isMobile ? mobileTreeOpen : desktopTreeOpen;
  useEffect(() => {
    if (isMobile) return;
    try { localStorage.setItem('filebox.treeOpen', desktopTreeOpen ? '1' : '0'); } catch { /* ignore */ }
  }, [desktopTreeOpen, isMobile]);
  // Search + date filter collapse behind a single toolbar button. The filter
  // panel row only exists while `filterOpen`, so the collapsed state takes
  // zero vertical space on both desktop and mobile.
  const [filterOpen, setFilterOpen] = useState(false);
  const filterInputRef = useRef<HTMLInputElement>(null);

  // The panel opens and closes ONLY through the toolbar button — no
  // outside-click, no Escape, nothing else touches it. Closing via the button
  // always clears the filters (see the button's onClick), so the button can
  // never stay highlighted with the panel closed: highlight ⟺ panel open.
  // Desktop: move focus into the search box when the panel opens so the
  // toolbar click lands straight in the filter. Mobile skips this — popping
  // the on-screen keyboard unprompted is jarring there.
  useEffect(() => {
    if (filterOpen && !isMobile) filterInputRef.current?.focus();
  }, [filterOpen, isMobile]);

  const closeTree = useCallback(() => setMobileTreeOpen(false), []);
  const toggleTree = useCallback(() => {
    if (!treeOpen) setRootOpen(false);
    if (isMobile) setMobileTreeOpen(open => !open);
    else setDesktopTreeOpen(open => !open);
  }, [treeOpen, isMobile]);
  // Desktop directory-tree width (px), resizable via the splitter and persisted.
  // Mobile ignores this (the tree is a ~70% / 260px overlay drawer there). Clamped on
  // read so a corrupt/out-of-range stored value can never wedge the layout.
  const TREE_MIN_W = 160;
  const TREE_MAX_W = 560;
  const TREE_DEFAULT_W = 240;
  const clampTreeW = (n: number) => Math.min(TREE_MAX_W, Math.max(TREE_MIN_W, n));
  const [treeWidth, setTreeWidth] = useState<number>(() => {
    try {
      const v = parseInt(localStorage.getItem('filebox.treeWidth') || '', 10);
      return Number.isFinite(v) ? clampTreeW(v) : TREE_DEFAULT_W;
    } catch { return TREE_DEFAULT_W; }
  });
  useEffect(() => {
    try { localStorage.setItem('filebox.treeWidth', String(treeWidth)); } catch { /* ignore */ }
  }, [treeWidth]);
  // True while the splitter is being dragged. A separate effect attaches the
  // window-level move/up listeners only during a drag, so there's no idle global
  // handler and cleanup is guaranteed on mouseup or unmount.
  const [treeDragging, setTreeDragging] = useState(false);
  // contentWrap bounds the tree + main area; its left edge is the origin we
  // measure the pointer against to derive the new width.
  const contentWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!treeDragging) return;
    const onMove = (e: MouseEvent | PointerEvent) => {
      const wrap = contentWrapRef.current;
      if (!wrap) return;
      const left = wrap.getBoundingClientRect().left;
      setTreeWidth(clampTreeW(e.clientX - left));
    };
    const onUp = () => setTreeDragging(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
    // Force the resize cursor + suppress text selection for the whole drag,
    // regardless of what the pointer is over.
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treeDragging]);
  // Refresh nonce: the toolbar Refresh button bumps this to ask the directory
  // tree to reload its expanded nodes (retries stuck/errored nodes and picks up
  // new subdirectories).
  const [treeRefreshNonce, setTreeRefreshNonce] = useState(0);
  const directoryRequest = useLatestRequest();
  const mapping = rootIdentity(agentId, roots, selectedRoot);
  const connection = useRef(0);
  const [failedConnection, setFailedConnection] = useState<{
    generation: number;
    mapping: string;
    path: string;
  } | null>(null);
  const wasOffline = useRef(offline);
  const lastRegistration = useRef(registrationId);
  const [reconnect, setReconnect] = useState(0);
  useEffect(() => onAgentRegistration(id => {
    if (id === agentId) setReconnect(++connection.current);
  }), [agentId]);

  const enabledRoots = useMemo(() => roots.filter((r) => r.enabled), [roots]);

  // Resolve the active root object so we can reconstruct the *full* server-side
  // address (path_display + currentPath) for the copy-address button. This
  // mirrors what AddressBar does internally. null until a root is selected.
  const activeRootObj = useMemo(
    () => roots.find((r) => r.name === selectedRoot) || null,
    [roots, selectedRoot],
  );
  // Full address = the root's absolute path_display joined with currentPath.
  // Both halves already start with '/'; we must avoid producing a "//" when
  // currentPath is the root ('/'). e.g. "/home/user" + "/" => "/home/user".
  // Empty until a root is selected.
  const fullAddress = useMemo(() => {
    if (!selectedRoot) return '';
    return fullServerAddress(roots, selectedRoot, currentPath);
  }, [roots, selectedRoot, currentPath]);

  // ── Pinning ──────────────────────────────────────────────────────────────
  // Paths are normalized with `normalizePinPath` (module scope) to match the
  // backend's validate_pinned_path canonical root-relative shape.

  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  // Contextual row action menu (triggered by touch `⋯`, long-press, or right-click).
  const [rowMenu, setRowMenu] = useState<{
    index: number;
    entry: api.FsEntry;
    fullPath: string;
    relPath: string;
    anchorEl?: HTMLElement | null;
    point?: { x: number; y: number };
  } | null>(null);
  const [rowMenuCopied, setRowMenuCopied] = useState(false);
  const [rowMenuError, setRowMenuError] = useState<string | null>(null);
  const [rowMenuPinBusy, setRowMenuPinBusy] = useState(false);
  const rowMenuCloseTimerRef = useRef<number | null>(null);
  const rowMenuSessionRef = useRef(0);

  const closeRowMenu = useCallback(() => {
    rowMenuSessionRef.current += 1;
    if (rowMenuCloseTimerRef.current !== null) {
      window.clearTimeout(rowMenuCloseTimerRef.current);
      rowMenuCloseTimerRef.current = null;
    }
    setRowMenu(null);
    setRowMenuCopied(false);
    setRowMenuError(null);
    setRowMenuPinBusy(false);
  }, []);

  useLayoutEffect(() => closeRowMenu, [mapping, registrationId, currentPath, active, closeRowMenu]);

  const handleOpenRowMenu = useCallback(
    (index: number, entry: api.FsEntry, fullPath: string, relPath: string, trigger: RowMenuTrigger) => {
      if (rowMenuCloseTimerRef.current !== null) {
        window.clearTimeout(rowMenuCloseTimerRef.current);
        rowMenuCloseTimerRef.current = null;
      }
      rowMenuSessionRef.current += 1;
      setRowMenuCopied(false);
      setRowMenuError(null);
      setRowMenuPinBusy(false);
      setRowMenu((prev) => {
        if (prev && trigger.anchorEl && prev.anchorEl === trigger.anchorEl) {
          return null;
        }
        return {
          index,
          entry,
          fullPath,
          relPath,
          anchorEl: trigger.anchorEl,
          point: trigger.point,
        };
      });
    },
    [],
  );

  // Set of canonical pinned paths for the active root — shared by the toolbar
  // pin button, desktop folder-row hover pin, and the contextual row menu.
  const pinnedPathSet = useMemo(() => {
    const set = new Set<string>();
    if (activeRootObj) {
      for (const p of activeRootObj.pinned_folders) set.add(normalizePinPath(p));
    }
    return set;
  }, [activeRootObj]);

  // Is the folder currently being viewed already pinned in this root?
  const currentPinned = useMemo(() => {
    if (!activeRootObj) return false;
    return pinnedPathSet.has(normalizePinPath(currentPath));
  }, [activeRootObj, pinnedPathSet, currentPath]);

  // Toggle pin for any folder in the active root (current directory or a row
  // subfolder). Uses single-item atomic deltas (pin_add / pin_remove) instead
  // of sending the whole array, so rapid clicks or two tabs editing the same
  // root can't clobber each other.
  const togglePinForPath = useCallback(async (targetPath: string) => {
    if (!activeRootObj || pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    try {
      const norm = normalizePinPath(targetPath);
      const patch = pinnedPathSet.has(norm) ? { pin_remove: norm } : { pin_add: norm };
      await api.patchRoot(agentId, activeRootObj.name, patch);
      onRootsChange?.();
    } catch (e: any) {
      setPinError(friendlyMessage(e));
    } finally {
      setPinBusy(false);
    }
  }, [activeRootObj, pinnedPathSet, agentId, pinBusy, onRootsChange]);

  const togglePin = useCallback(() => togglePinForPath(currentPath), [togglePinForPath, currentPath]);

  // Close the root dropdown when clicking outside it or pressing Escape.
  // The panel is anchored to the trigger via the shared `rootRef` wrapper.
  useEffect(() => {
    if (!rootOpen) {
      setHoveredRoot(null);
      return;
    }
    const close = () => {
      setRootOpen(false);
      setHoveredRoot(null);
    };
    const onDown = (e: Event) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [rootOpen]);

  // Clear the local file list when the agent changes — the parent owns which
  // root/path is shown, but the fetched entries (and any stale error) are this
  // component's concern. Keeps a switching agent from flashing the previous
  // agent's files before the new listing loads.
  const prevAgentIdRef = useRef(agentId); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (prevAgentIdRef.current !== agentId) {
      setEntries([]);
      setError(null);
      prevAgentIdRef.current = agentId;
    }
  }, [agentId]);

  const loadDir = useCallback(async (append = false) => {
    if (!selectedRoot) return;

    setFailedConnection(null);
    let attemptedConnection = connection.current;
    const request = directoryRequest.begin();
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
      setEntries([]);
      setNextCursor(null);
    }
    setError(null);

    try {
      const cursor = append && nextCursor ? nextCursor : undefined;
      const data = await retryAsync(
        (_, signal) => {
          attemptedConnection = connection.current;
          return listDirectory(agentId, selectedRoot, currentPath, PAGE_LIMIT, cursor, false, signal);
        },
        {
          maxAttempts: 3,
          maxDurationMs: 60_000,
          agentId,
          signal: request,
        },
      );
      if (request.aborted) return;
      setEntries((prev) => append ? [...prev, ...data.items] : data.items);
      setNextCursor(data.next_cursor);
    } catch (e: unknown) {
      if (request.aborted) return;
      const err = e as { name?: string; message?: string; error?: string };
      if (err?.name === 'AbortError') return;
      if (isRetryableError(e)) {
        setFailedConnection({ generation: attemptedConnection, mapping, path: currentPath });
      }
      setError(err.message || err.error || friendlyMessage(e) || 'Failed to list directory');
      if (!append) setEntries([]);
    } finally {
      if (!request.aborted) {
        directoryRequest.finish(request);
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [agentId, selectedRoot, currentPath, nextCursor, directoryRequest, mapping]);

  useEffect(() => {
    if (!offline && (wasOffline.current || lastRegistration.current !== registrationId)) connection.current++;
    wasOffline.current = offline;
    lastRegistration.current = registrationId;
  }, [offline, registrationId]);

  useEffect(() => {
    loadDir(false);
    return directoryRequest.cancel;
  }, [mapping, currentPath]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // The last attempt may fail either before or after the online edge.
    if (!offline && failedConnection?.mapping === mapping && failedConnection.path === currentPath
      && failedConnection.generation < connection.current) {
      void loadDir(false);
    }
  }, [failedConnection, offline, registrationId, reconnect, mapping, currentPath, loadDir]);

  const dragScope = useMemo(() => active && selectedRoot
    ? { agentId, registrationId, mapping, openFile: onFileSelect }
    : undefined, [active, selectedRoot, agentId, registrationId, mapping, onFileSelect]);

  const navigateTo = useCallback((entry: api.FsEntry, keep = false, side?: DropSide) => {
    if (entry.denied) return;
    if (entry.entry_type === 'directory') {
      const sep = currentPath.endsWith('/') ? '' : '/';
      onApplyNav(selectedRoot!, currentPath + sep + entry.name);
    } else {
      const path = currentPath === '/' ? `/${entry.name}` : `${currentPath}/${entry.name}`;
      if (side) onFileSelect(selectedRoot!, path, entry, { mode: 'drop', side });
      else if (keep) onFileSelect(selectedRoot!, path, entry, { mode: 'keep' });
      else onFileSelect(selectedRoot!, path, entry);
    }
  }, [currentPath, selectedRoot, onApplyNav, onFileSelect]);

  const navigateUp = useCallback(() => {
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    onApplyNav(selectedRoot!, '/' + parts.join('/'));
  }, [currentPath, selectedRoot, onApplyNav]);

  // Stable callback the directory tree calls when a folder is clicked. Kept
  // referentially stable (via useCallback) so the memoized tree rows don't all
  // re-render on every FileBrowser render — without this the inline arrow
  // would be a fresh function each render and bust React.memo on every row.
  const handleTreeNavigate = useCallback((path: string) => {
    if (selectedRoot) onApplyNav(selectedRoot, path);
    if (isMobile) closeTree();
  }, [selectedRoot, onApplyNav, isMobile, closeTree]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortAsc(!sortAsc);
    } else {
      setSortBy(key);
      setSortAsc(true);
    }
  };

  // Sort entries: directories first, then by sort key
  const sortedEntries = useMemo(() => {
    const sorted = [...entries].sort((a, b) => {
      // Directories always first
      if (a.entry_type === 'directory' && b.entry_type !== 'directory') return -1;
      if (a.entry_type !== 'directory' && b.entry_type === 'directory') return 1;

      let cmp = 0;
      if (sortBy === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      } else if (sortBy === 'modified') {
        const da = a.modified ? new Date(a.modified).getTime() : 0;
        const db = b.modified ? new Date(b.modified).getTime() : 0;
        cmp = da - db;
      } else if (sortBy === 'size') {
        cmp = (a.size ?? 0) - (b.size ?? 0);
      }
      return sortAsc ? cmp : -cmp;
    });
    return sorted;
  }, [entries, sortBy, sortAsc]);

  const dateRangeInvalid =
    dateFilter.preset === 'custom' &&
    isCustomDateRangeInvalid(dateFilter.after, dateFilter.before);
  const dateFilterActive = isDateFilterActive(dateFilter);

  // Name filter first (glob / regex). Derive the error flag in the memo — never
  // setState during useMemo (that re-renders mid-render and is a React footgun).
  // On invalid regex keep the unfiltered-by-name list so a bad pattern does
  // not blank the directory.
  const nameFilter = useMemo(() => {
    if (!filterText.trim()) {
      return { entries: sortedEntries, error: false };
    }
    try {
      const pattern = globToRegex(filterText);
      const re = new RegExp(pattern, 'i');
      return {
        entries: sortedEntries.filter((e) => re.test(e.name)),
        error: false,
      };
    } catch {
      return { entries: sortedEntries, error: true };
    }
  }, [sortedEntries, filterText]);

  // Date filter ANDed with name filter. Client-side over the loaded listing.
  // Invalid custom range (From > To): skip date filter so the list does not
  // go blank while the user fixes the bounds; surface an error in the bar.
  const filteredEntries = useMemo(() => {
    let list = nameFilter.entries;
    if (dateFilterActive) {
      list = list.filter((e) => matchesDateFilter(e.modified, dateFilter));
    }
    return list;
  }, [nameFilter.entries, dateFilter, dateFilterActive]);

  const filterError = nameFilter.error;

  // Keep "new" badges honest: refresh the clock whenever the listing changes
  // (so a late re-list after idle isn't judged against a stale mount time),
  // then tick only while at least one loaded entry is still in the window.
  useEffect(() => {
    setNowMs(Date.now());
  }, [entries]);
  const hasRecentEntry = useMemo(
    () => entries.some((e) => isRecentlyModified(e.modified, nowMs)),
    [entries, nowMs],
  );
  useEffect(() => {
    if (!hasRecentEntry) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [hasRecentEntry]);

  // Report current visible entries to parent (for keyboard navigation).
  // Uses a signature ref so we only fire when something actually changed.
  const lastSigRef = useRef('');
  useEffect(() => {
    if (!onEntriesChange || !selectedRoot) return;
    const sig = `${selectedRoot}@${currentPath}|` +
      filteredEntries.map((e) => `${e.entry_type}:${e.name}:${e.denied ? '1' : '0'}`).join(',');
    if (sig === lastSigRef.current) return;
    lastSigRef.current = sig;
    onEntriesChange({ root: selectedRoot, path: currentPath, entries: filteredEntries });
  }, [filteredEntries, selectedRoot, currentPath, onEntriesChange]);

  // Build display rows: ".." + filtered entries
  const showBack = currentPath !== '/';
  const rows: (api.FsEntry | null)[] = showBack ? [null, ...filteredEntries] : [...filteredEntries];

  const sortIndicator = (key: SortKey) => {
    if (sortBy !== key) return '';
    return sortAsc ? ' ↑' : ' ↓';
  };

  // Date column width is derived inside useFileListLayout from visible entries.
  const layoutRows = useMemo(
    () => filteredEntries.map((e) => ({ entry: e, modified: e.modified })),
    [filteredEntries],
  );
  const {
    gridTemplateColumns,
    bodyHeight,
    padRight,
    outerElementType,
    hoverNamePad,
    showSizeColumn: layoutShowSize,
  } = useFileListLayout(containerRef, {
    showRootColumn: false,
    isMobile,
    rows: layoutRows,
    hasRows: rows.length > 0,
    // Desktop hover shows [+ or Pin] + [Copy] + [⋯] (2 extra buttons besides Copy).
    extraHoverActions: 2,
    showMenuColumn,
    active,
    // Header is a sibling above containerRef — pass bodyRef so we do not
    // incorrectly subtract FILE_LIST_COL_HEADER_HEIGHT from the list height.
  }, containerRef);

  const rowMenuActions = useMemo<FileRowMenuAction[]>(() => {
    if (!rowMenu) return [];
    let actions: FileRowMenuAction[] = [
      {
        kind: 'button',
        id: 'copy-path',
        label: rowMenuCopied ? 'Copied full path' : 'Copy full path',
        icon: rowMenuCopied
          ? <IconCheck style={{ width: 15, height: 15 }} />
          : <IconClipboard style={{ width: 15, height: 15 }} />,
        success: rowMenuCopied,
        onSelect: () => {
          const session = rowMenuSessionRef.current;
          setRowMenuError(null);
          void copyToClipboard(rowMenu.fullPath, `row-menu-${rowMenu.index}`).then((ok) => {
            if (rowMenuSessionRef.current !== session) return;
            if (!ok) {
              setRowMenuError('Could not copy path to clipboard.');
              return;
            }
            setRowMenuCopied(true);
            rowMenuCloseTimerRef.current = window.setTimeout(closeRowMenu, 450);
          });
        },
      },
    ];

    if (rowMenu.entry.entry_type === 'file' && !rowMenu.entry.denied && selectedRoot) {
      for (const action of previewRowActions(canOpenOther)) {
        actions = [...actions, {
          ...action,
          onSelect: () => {
            closeRowMenu();
            onFileSelect(selectedRoot, rowMenu.relPath, rowMenu.entry, { mode: action.id });
          },
        }];
      }
      if (onAddToCollection) {
        actions = [...actions, {
          kind: 'button',
          id: 'add-collection',
          label: 'Add to collection',
          icon: <IconCollection style={{ width: 15, height: 15 }} />,
          onSelect: () => {
            let point = rowMenu.point ?? null;
            if (!point && rowMenu.anchorEl && rowMenu.anchorEl.isConnected) {
              const r = rowMenu.anchorEl.getBoundingClientRect();
              point = { x: r.left, y: r.bottom };
            }
            const rel = rowMenu.relPath;
            const root = selectedRoot;
            closeRowMenu();
            onAddToCollection(root, rel, null, point);
          },
        }];
      }
      actions = [...actions, {
        kind: 'download',
        id: 'download',
        label: 'Download',
        icon: <IconDownload style={{ width: 15, height: 15 }} />,
        agentId,
        root: selectedRoot,
        path: rowMenu.relPath,
        onAfterClick: closeRowMenu,
      }];
    }

    if (rowMenu.entry.entry_type === 'directory' && !rowMenu.entry.denied && activeRootObj) {
      const norm = normalizePinPath(rowMenu.relPath);
      const isPinned = activeRootObj.pinned_folders.some((p) => normalizePinPath(p) === norm);
      actions = [...actions, {
        kind: 'button',
        id: 'pin-folder',
        label: rowMenuPinBusy
          ? (isPinned ? 'Unpinning…' : 'Pinning…')
          : (isPinned ? 'Unpin from sidebar' : 'Pin to sidebar'),
        icon: <IconPin style={{ width: 15, height: 15 }} />,
        active: isPinned,
        disabled: rowMenuPinBusy,
        onSelect: () => {
          const session = rowMenuSessionRef.current;
          setRowMenuPinBusy(true);
          setRowMenuError(null);
          const patch = isPinned ? { pin_remove: norm } : { pin_add: norm };
          void api.patchRoot(agentId, activeRootObj.name, patch)
            .then(() => {
              onRootsChange?.();
              if (rowMenuSessionRef.current === session) closeRowMenu();
            })
            .catch((e: unknown) => {
              if (rowMenuSessionRef.current !== session) return;
              setRowMenuError(friendlyMessage(e));
              setRowMenuPinBusy(false);
            });
        },
      }];
    }

    return actions;
  }, [
    canOpenOther, onFileSelect,
    rowMenu,
    rowMenuCopied,
    rowMenuPinBusy,
    copyToClipboard,
    closeRowMenu,
    selectedRoot,
    onAddToCollection,
    agentId,
    activeRootObj,
    onRootsChange,
  ]);

  const rowItemData = useMemo(
    () => ({
      rows,
      hoveredIdx,
      setHoveredIdx,
      currentPath,
      fullAddress,
      copiedPath,
      copyToClipboard,
      isMobile,
      nameAlignRight,
      fileNameSerif,
      onNavigateUp: navigateUp,
      onNavigateEntry: navigateTo,
      dragScope,
      nowMs,
      gridTemplateColumns,
      hoverNamePad,
      showSizeColumn: layoutShowSize,
      showMenuColumn,
      activeMenuRelPath: rowMenu?.relPath ?? null,
      onOpenRowMenu: handleOpenRowMenu,
      selectedRoot,
      onAddToCollection,
      pinnedPathSet,
      pinBusy,
      onToggleRowPin: activeRootObj ? togglePinForPath : undefined,
    }),
    [
      rows,
      hoveredIdx,
      currentPath,
      fullAddress,
      copiedPath,
      copyToClipboard,
      isMobile,
      nameAlignRight,
      fileNameSerif,
      navigateUp,
      navigateTo,
      dragScope,
      nowMs,
      gridTemplateColumns,
      hoverNamePad,
      layoutShowSize,
      showMenuColumn,
      rowMenu?.relPath,
      handleOpenRowMenu,
      selectedRoot,
      onAddToCollection,
      pinnedPathSet,
      pinBusy,
      activeRootObj,
      togglePinForPath,
    ],
  );
  const clearStyle = isMobile ? styles.filterClearMobile : styles.filterClear;
  const clearIcon = isMobile ? <IconClose style={{ width: 14, height: 14 }} /> : '×';
  return (
    <div style={styles.container}>
      <div style={styles.toolbar}>
        {/* Root selector — a hand-rolled dropdown instead of native <select>.
            The native control renders an OS-styled popup we can't theme, and
            can't carry per-root extra info. The trigger shows the current root
            + a chevron; the panel lists enabled roots with their server path.
            Behavior matches the old <select>: remember the path of the root
            we're leaving, then swap root and restore that root's last path. */}
        <div ref={rootRef} style={{ ...styles.rootSelect, ...(isMobile ? { flexGrow: 1, flexBasis: '100%' } : {}) }}>
          <button
            type="button"
            onClick={() => setRootOpen((v) => !v)}
            style={{
              ...styles.rootTrigger,
              ...(rootOpen ? styles.rootTriggerOpen : {}),
              // On mobile the trigger spans the full row width so long root
              // names stay readable; on desktop it caps at 220px to leave room
              // for the icon buttons beside it.
              ...(isMobile ? { width: '100%', maxWidth: 'none' } : {}),
            }}
            aria-haspopup="listbox"
            aria-expanded={rootOpen}
            title={selectedRoot ? `Root: ${selectedRoot}` : 'Select root'}
          >
            <span style={styles.rootTriggerLabel}>
              {selectedRoot || 'Select root…'}
            </span>
            <svg
              style={{ display: 'block', transition: 'transform 0.15s', transform: rootOpen ? 'rotate(180deg)' : 'none' }}
              width="12" height="12" viewBox="0 0 16 16" fill="none"
            >
              <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
          {rootOpen && (
            <div
              style={{
                ...styles.rootPanel,
                // On small screens pin the panel to the wrapper's right edge
                // instead of its left, so a trigger near the viewport's right
                // side can't push the panel off-screen. On desktop keep
                // left-aligned (matches the trigger's left edge).
                ...(isMobile ? { left: 0, right: 0, minWidth: 0 } : {}),
              }}
              role="listbox"
              // Clear hover when the pointer leaves the whole panel (not per
              // row — same rule as the preview tab-jump listbox).
              onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHoveredRoot(null); }}
            >
              {enabledRoots.map((r) => {
                const isSel = r.name === selectedRoot;
                const isHovered = hoveredRoot === r.name;
                return (
                  <button
                    key={r.name}
                    type="button"
                    role="option"
                    aria-selected={isSel}
                    style={menuListItemStyle({ selected: isSel, hovered: isHovered })}
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHoveredRoot(r.name); }}
                    onClick={() => {
                      // Switching roots: the parent restores the target root's
                      // remembered path (it owns the path-memory map). We just
                      // close the dropdown here.
                      onSwitchRoot(r.name);
                      setRootOpen(false);
                      setHoveredRoot(null);
                    }}
                    title={r.path_display}
                  >
                    <span style={menuList.itemTitle}>{r.name}</span>
                    <span style={menuListSubStyle(isSel)}>{r.path_display}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <button
          onClick={() => { loadDir(false); setTreeRefreshNonce((n) => n + 1); }}
          style={styles.refreshBtn}
          title="Refresh"
          aria-label="Refresh directory"
        >
          <IconRefresh />
        </button>
        {/* Tree view toggle: shows a directory tree for navigating deep paths
            that overflow the horizontal address bar. On desktop it docks left of
            the file list; on mobile it opens as a left drawer overlaying the
            list (side-by-side would be too cramped on a narrow screen). Sits
            beside Refresh so the two navigation controls stay together. */}
        <button
          onClick={toggleTree}
          style={treeOpen ? styles.treeBtnActive : styles.treeBtn}
          title={treeOpen ? 'Hide directory tree' : 'Show directory tree'}
          aria-pressed={treeOpen}
        >
          <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="2" y="2" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.3"/>
            <rect x="2" y="10" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.3"/>
            <path d="M6 4h8M6 12h4v-8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
        {/* Filter toggle: search + modification-date filter collapse behind a
            single button. The panel is a full-width row below the toolbar and
            only exists while open — zero vertical space otherwise. The button
            is the ONLY control: opening shows the panel; pressing it again
            CLEARS the filters and collapses the panel, so the highlight
            always disappears with it. Nothing else (outside click, Esc, view
            switch, sort, file click) touches the filter state. */}
        <button
          onClick={() => {
            if (filterOpen) {
              // Pressing the button again = undo: wipe query + date filter
              // and collapse. This is the only path that clears or closes.
              setFilterText('');
              setDateFilter(EMPTY_DATE_FILTER);
              setFilterOpen(false);
            } else {
              setFilterOpen(true);
            }
          }}
          style={(filterOpen || filterText.trim() || dateFilterActive) ? styles.filterBtnActive : styles.filterBtn}
          title={filterOpen ? 'Close & clear search / date filter' : 'Search and filter files'}
          aria-label="Search and filter files"
          aria-expanded={filterOpen}
          aria-controls={filterOpen ? 'file-filter-panel' : undefined}
        >
          {/* Funnel glyph (Feather-style, scaled to 16×16): wide mouth at the
              top, narrowing to the stem — the conventional "filter" mark.
              Drawn as SVG so it matches the stroke weight of the neighboring
              refresh / tree / align icons. */}
          <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M14.7 2H1.3l5.4 6.3v4.4l2.6 1.3V8.3L14.7 2z" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
        <button
          onClick={() => setNameAlignRight((v) => !v)}
          style={nameAlignRight ? styles.alignBtnActive : styles.alignBtn}
          title={nameAlignRight
            ? 'Filenames pinned right (long names show …suffix)'
            : 'Filenames pinned left (long names show prefix…)'}
          aria-pressed={nameAlignRight}
        >
          {/* Align-edge bars: bars hug the LEFT when left-aligned, the RIGHT
              when right-aligned — so the glyph itself shows which edge names
              stick to. The same bar lengths render in both states; only the
              x-offset flips, which reads as "the block moved to the other side". */}
          {nameAlignRight ? (
            <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none">
              <rect x="1" y="2.5" width="14" height="1.5" rx="0.75" fill="currentColor" />
              <rect x="5" y="7.25" width="10" height="1.5" rx="0.75" fill="currentColor" />
              <rect x="1" y="12" width="14" height="1.5" rx="0.75" fill="currentColor" />
            </svg>
          ) : (
            <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none">
              <rect x="1" y="2.5" width="14" height="1.5" rx="0.75" fill="currentColor" />
              <rect x="1" y="7.25" width="10" height="1.5" rx="0.75" fill="currentColor" />
              <rect x="1" y="12" width="14" height="1.5" rx="0.75" fill="currentColor" />
            </svg>
          )}
        </button>
        <button
          onClick={() => setFileNameSerif((v) => !v)}
          style={fileNameSerif ? styles.fontBtnActive : styles.fontBtn}
          title={fileNameSerif
            ? 'Filename font: serif (click for sans-serif)'
            : 'Filename font: sans-serif (click for serif)'}
          aria-pressed={fileNameSerif}
        >
          {/* Font glyph: a capital A. In serif mode it carries serifs (the
              little feet/finials); in sans mode it is a plain geometric A.
              The glyph itself signals the current font. */}
          {fileNameSerif ? (
            <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M8 2.5L2.7 13h2l0.85-2h4.9l0.85 2h2L8 2.5z" fill="currentColor" />
              <path d="M6.2 9.3L8 5l1.8 4.3H6.2z" fill="#fff" />
              {/* serifs */}
              <rect x="2" y="12.9" width="4.5" height="0.8" fill="currentColor" />
              <rect x="9.5" y="12.9" width="4.5" height="0.8" fill="currentColor" />
              <rect x="6.7" y="2.6" width="2.6" height="0.7" fill="currentColor" />
            </svg>
          ) : (
            <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M8 2.5L2.7 13h2l0.85-2h4.9l0.85 2h2L8 2.5z" fill="currentColor" />
              <path d="M6.2 9.3L8 5l1.8 4.3H6.2z" fill="#fff" />
            </svg>
          )}
        </button>
        {/* Pin / unpin the folder currently being viewed. The pinned set lives
            per-root in agent_state.json (backend-authoritative), so this PATCHes
            a single-item delta (pin_add / pin_remove) — NOT the whole array —
            so rapid clicks or two tabs editing the same root can't clobber each
            other (last-array-wins would). Disabled when no root is selected.
            Active (accent) when the current folder is already pinned. Errors are
            surfaced inline just below the toolbar, not only in the title. */}
        <button
          onClick={togglePin}
          style={{
            ...(currentPinned ? styles.pinBtnActive : styles.pinBtn),
            ...(!activeRootObj || pinBusy ? { opacity: 0.4, cursor: 'not-allowed' } : {}),
          }}
          title={
            pinError
              ? pinError
              : currentPinned
                ? 'Unpin this folder'
                : 'Pin this folder to the sidebar'
          }
          aria-pressed={currentPinned}
          disabled={!activeRootObj || pinBusy}
        >
          <IconPin />
        </button>
        {/* Copy the FULL server-side address of the directory currently being
            viewed (root path_display + currentPath). Disabled when no root is
            selected yet (e.g. agent has no enabled roots). Reuses copyToClipboard
            so the same fallback + transient "Copied" feedback applies. */}
        <button
          onClick={() => copyToClipboard(fullAddress, 'toolbar-path')}
          style={{
            ...(copiedPath === 'toolbar-path' ? styles.copyPathBtnActive : styles.copyPathBtn),
            ...(activeRootObj ? {} : { opacity: 0.4, cursor: 'not-allowed' }),
          }}
          title={copiedPath === 'toolbar-path' ? 'Copied!' : 'Copy full directory address'}
          disabled={!activeRootObj}
        >
          {copiedPath === 'toolbar-path' ? (
            // checkmark glyph shown for ~2s after a successful copy
            <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          ) : (
            // clipboard glyph
            <svg style={{ display: 'block' }} width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="3" y="4" width="9" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.3"/>
              <path d="M5.5 4V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
              <path d="M6 8h4M6 10.5h2.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"/>
            </svg>
          )}
        </button>
        {loading && <span style={styles.spinner} />}
      </div>
      {/* Visible pin error. The pin button also carries the message in its
          title, but a hover-only cue violates "never freeze silently" — a user
          on touch or who never hovers wouldn't see that the pin was rejected
          (e.g. by a legacy agent or a vanished folder). Shown here, just below
          the toolbar, with a dismiss × so it doesn't linger after the user
          reads it. */}
      {pinError && (
        <div style={styles.pinErrorRow} role="alert">
          <span style={styles.pinErrorText}>{pinError}</span>
          <button
            onClick={() => setPinError(null)}
            style={styles.pinErrorDismiss}
            title="Dismiss"
            aria-label="Dismiss pin error"
          >
            <IconClose />
          </button>
        </div>
      )}
      {filterOpen && (
        <div id="file-filter-panel" style={styles.filterBar}>
          <div style={isMobile ? { ...styles.filterRow, flexWrap: 'wrap' } : styles.filterRow}>
            <TextInput compact={isMobile}
              frameStyle={{ flex: '1 0 72px' }}
              invalid={!!filterError}
              ref={filterInputRef}
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={isMobile ? 'Search…' : 'Search files... (* and ? supported)'}
              style={{ ...styles.filterInput, borderColor: filterError ? c.danger : c.border }}
            />
            {filterText && (
              <button onClick={() => setFilterText('')} style={clearStyle} title="Clear name filter" aria-label="Clear name filter">
                {clearIcon}
              </button>
            )}
            <DateFilterControl
              value={dateFilter}
              onChange={setDateFilter}
              isMobile={isMobile}
              matchCount={dateFilterActive ? filteredEntries.length : null}
              onOpenChange={(open) => {
                // Date filter is a full-viewport sheet on mobile — never leave
                // the folder drawer open underneath it.
                if (open && isMobile) closeTree();
              }}
            />
            {dateFilterActive && (
              <button
                onClick={() => setDateFilter(EMPTY_DATE_FILTER)}
                style={clearStyle}
                title="Clear date filter"
                aria-label="Clear date filter"
              >
                {clearIcon}
              </button>
            )}
            {(filterText || dateFilterActive) && !filterError && !dateRangeInvalid && (
              <span style={styles.filterCount}>
                {filteredEntries.length}{isMobile ? '' : ` match${filteredEntries.length !== 1 ? 'es' : ''}`}
              </span>
            )}
            {filterError && <span style={styles.filterError}>Invalid regex</span>}
            {dateRangeInvalid && (
              <span style={styles.filterError} role="alert">Invalid range</span>
            )}
          </div>
        </div>
      )}

      <div ref={contentWrapRef} style={{ ...styles.contentWrap, position: 'relative' }}>
        {treeOpen && selectedRoot && activeRootObj && isMobile && (
          <div style={styles.treeBackdrop} onClick={closeTree} />
        )}
        {treeOpen && selectedRoot && activeRootObj && (
          <DirectoryTree
            key={mapping}
            agentId={agentId}
            rootName={selectedRoot}
            rootPath={activeRootObj.path_display}
            currentPath={currentPath}
            overlay={isMobile}
            onClose={isMobile ? closeTree : undefined}
            width={treeWidth}
            refreshNonce={treeRefreshNonce}
            onNavigate={handleTreeNavigate}
          />
        )}
        {/* Desktop-only resize splitter between the tree and the file list.
            Double-click resets to the default width so a mis-drag can't wedge
            the tree too narrow/wide. Hidden on mobile (overlay drawer). */}
        {treeOpen && selectedRoot && activeRootObj && !isMobile && (
          <TreeSplitter
            active={treeDragging}
            onStart={() => setTreeDragging(true)}
            onReset={() => setTreeWidth(TREE_DEFAULT_W)}
          />
        )}
        <div style={styles.mainArea}>
          <AddressBar
            selectedRoot={selectedRoot}
            currentPath={currentPath}
            roots={roots}
            entries={entries}
            agentId={agentId}
            onNavigate={onApplyNav}
          />

          {/* Column headers */}
          <div style={{
            ...fileListStyles.colHeader,
            gridTemplateColumns,
            paddingRight: 12 + padRight,
          }}>
            <span style={fileListStyles.colIcon} />
            <span
              style={{ ...fileListStyles.colName, cursor: 'pointer', ...(nameAlignRight ? { textAlign: 'right' } : {}) }}
              onClick={() => toggleSort('name')}
            >
              Name{sortIndicator('name')}
            </span>
            <span
              style={{ ...fileListStyles.colDate, cursor: 'pointer' }}
              onClick={() => toggleSort('modified')}
            >
              Modified{sortIndicator('modified')}
            </span>
            {!isMobile && layoutShowSize && (
              <span
                style={{ ...fileListStyles.colSize, cursor: 'pointer' }}
                onClick={() => toggleSort('size')}
              >
                Size{sortIndicator('size')}
              </span>
            )}
            {showMenuColumn && <span style={fileListStyles.colMenu} />}
          </div>

          <div ref={containerRef} style={styles.listContainer}>
            {!selectedRoot && enabledRoots.length === 0 ? (
              <div style={styles.emptyState}>
                <p style={styles.emptyText}>No roots configured.</p>
                <p style={styles.emptyHint}>Add a root in Settings.</p>
              </div>
            ) : error ? (
              <div style={styles.errorContainer}>
                <p style={styles.errorText}>{friendlyMessage({ error })}</p>
                <button onClick={() => loadDir(false)} style={styles.retryBtn}>Retry</button>
              </div>
            ) : rows.length === 0 && !loading ? (
              // At root, `rows` is exactly the filtered list so this catches
              // "no matches". In a subdirectory the synthetic ".." keeps
              // rows non-empty; the filter bar's "0 matches" covers that case
              // without removing the parent-nav affordance.
              <div style={styles.empty}>
                {filterText.trim() || dateFilterActive ? 'No matches for current filters' : 'Empty directory'}
              </div>
            ) : (
              <>
                <VList
                  ref={listRef as any}
                  height={Math.max(0, bodyHeight - (nextCursor ? 40 : 0))}
                  itemCount={rows.length}
                  itemSize={ROW_HEIGHT}
                  itemData={rowItemData}
                  width="100%"
                  outerElementType={outerElementType}
                >
                  {Row}
                </VList>
                {nextCursor && (
                  <div style={styles.loadMore}>
                    <button
                      onClick={() => loadDir(true)}
                      disabled={loadingMore}
                      style={styles.loadMoreBtn}
                    >
                      {loadingMore ? 'Loading...' : 'Load more'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {rowMenu && rowMenuActions.length > 0 && (
        <FileRowActionMenu
          entry={rowMenu.entry}
          fullPath={rowMenu.fullPath}
          isMobile={isMobile}
          anchorEl={rowMenu.anchorEl}
          anchorPoint={rowMenu.point}
          actions={rowMenuActions}
          error={rowMenuError}
          onClose={closeRowMenu}
        />
      )}
    </div>
  );
}

export function globToRegex(glob: string): string {
  // If it contains regex-only chars but no glob chars, treat as raw regex
  const hasGlob = glob.includes('*') || glob.includes('?');
  const hasRegexChars = /[+^${}()|[\]\\]/.test(glob);
  if (!hasGlob && hasRegexChars) return glob;

  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      re += '.*';
    } else if (c === '?') {
      re += '.';
    } else if ('+^${}()|[]\\.'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return re;
}

// Compact form for narrow mobile rows — see fileListShared.formatDateShort.

const styles: Record<string, React.CSSProperties> = {
  container: { display: 'flex', flexDirection: 'column', height: '100%', fontFamily: font.sans },
  toolbar: {
    padding: '8px 12px', borderBottom: `1px solid ${c.border}`,
    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
    background: c.bg,
  },
  // ── Root selector (custom dropdown) ──
  // Wrapper establishes the positioning context for the absolutely-positioned
  // panel. `position: relative` here anchors the panel to the trigger.
  // `minWidth: 0` lets the trigger shrink within a flex row so the toolbar
  // can't be pushed off-screen by a long root name on narrow widths.
  rootSelect: { position: 'relative', flexShrink: 1, minWidth: 0 },
  // Trigger: same height (28) and radius as the toolbar icon buttons so the
  // root selector reads as part of the same control row. Uses a transparent
  // background + the same border/text token as the icon buttons — a filled
  // surface made it visually heavier than its neighbors. Inline-styled only
  // (no CSS) per the project's theme-token rule.
  //
  // IMPORTANT: use the border LONGHANDs (borderWidth/borderStyle/borderColor),
  // NOT the `border` shorthand. The open state overrides `borderColor`; if the
  // base used the shorthand (one `border` key) while the override used the
  // longhand (a separate `borderColor` key), React's style-diff would, on
  // close, re-apply `border` then CLEAR the now-absent `borderColor` key —
  // leaving border-color unset and falling back to currentColor (the text
  // color = near-black). Keeping borderColor as its own key in BOTH states
  // means React never clears it, so the color always has an explicit value.
  rootTrigger: {
    display: 'flex', alignItems: 'center', gap: 6,
    padding: '0 10px', height: 28, minWidth: 0, maxWidth: 220,
    borderRadius: radius.md,
    borderWidth: 1, borderStyle: 'solid', borderColor: c.border,
    background: 'transparent', color: c.text, cursor: 'pointer',
    fontSize: 13, fontFamily: font.sans, fontWeight: 500,
    outline: 'none', transition: 'border-color 0.15s, box-shadow 0.15s',
  },
  rootTriggerOpen: {
    borderColor: c.accent,
    boxShadow: `0 0 0 2px ${c.accentBg}`,
  },
  rootTriggerLabel: {
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    // allow the label to shrink so the chevron stays visible on narrow widths
    flex: '1 1 auto', minWidth: 0,
  },
  // Panel: absolutely positioned under the trigger. Row chrome comes from the
  // shared `menuList` tokens (same as the preview tab-jump picker). Positioning
  // stays local — desktop left-aligned, mobile full-width via inline override.
  rootPanel: {
    ...menuList.panel,
    position: 'absolute', top: 'calc(100% + 4px)', left: 0,
    minWidth: '100%', maxWidth: 360, zIndex: 50,
    maxHeight: 320, overflowY: 'auto',
  },
  refreshBtn: {
    padding: 0, borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, transition: 'background 0.15s, border-color 0.15s, color 0.15s',
    width: 34, height: 28, flexShrink: 0, boxSizing: 'border-box',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  alignBtn: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  alignBtnActive: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.accent}`,
    background: c.accentBg, color: c.accent, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  fontBtn: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  fontBtnActive: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.accent}`,
    background: c.accentBg, color: c.accent, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  // Filter toggle: same 34×28 box model as the align/font/pin buttons. Idle =
  // neutral outline; active (accent) while the panel is open OR a name/date
  // filter is applied, so the collapsed state still signals filtering.
  filterBtn: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  filterBtnActive: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.accent}`,
    background: c.accentBg, color: c.accent, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  // Pin toggle button: matches the align/font/copy box model. Idle = neutral
  // outline with a hollow pin; active (pinned) = accent border + accentBg with
  // a filled pin. `:disabled` (no root selected / busy) handled via inline opacity.
  pinBtn: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  pinBtnActive: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.accent}`,
    background: c.accentBg, color: c.accent, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  // Inline pin error: shown just below the toolbar when a pin/unpin was
  // rejected (legacy agent, vanished folder, etc.). Dismissible so it doesn't
  // outlive the user's attention; role="alert" for screen readers.
  pinErrorRow: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '6px 12px', margin: '6px 12px 0',
    borderRadius: radius.md, background: c.dangerBg, border: `1px solid ${c.danger}`,
  },
  pinErrorText: { flex: 1, fontSize: 12, color: c.danger, fontFamily: font.sans },
  pinErrorDismiss: {
    flexShrink: 0, width: 22, height: 22, padding: 0, lineHeight: 1,
    border: 'none', background: 'transparent', cursor: 'pointer',
    color: c.danger, borderRadius: radius.sm,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  // Copy-address button: same box model as the align / font toggle buttons so
  // the four toolbar buttons read as one consistent group. Default = idle
  // outline; the "Active" variant is the transient success state shown right
  // after a copy (green accent + checkmark). `:disabled` (no root selected)
  // is handled via inline opacity — see button style below.
  copyPathBtn: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
    // Note: the disabled visual (dimmed + not-allowed) is applied via inline
    // style override in the JSX — React inline styles can't express :disabled.
  },
  copyPathBtnActive: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.success}`,
    background: c.successBg, color: c.success, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  spinner: {
    width: 14, height: 14, border: `2px solid ${c.border}`,
    borderTopColor: c.accent, borderRadius: '50%',
    animation: 'spin 0.6s linear infinite',
  },
  filterBar: {
    padding: '6px 10px', borderBottom: `1px solid ${c.border}`,
    display: 'flex', flexDirection: 'column', gap: 6,
    background: c.bg,
  },
  filterRow: {
    display: 'flex', alignItems: 'center', gap: 6,
    minWidth: 0,
  },
  // NOTE: border longhands (not the shorthand) because the JSX overrides
  // `borderColor` to flag an invalid regex — same React style-diff trap as
  // rootTrigger (shorthand base + longhand override => borderColor gets
  // cleared on next render => falls back to currentColor = black).
  filterInput: {
    flex: 1, minWidth: 0, padding: '6px 10px', borderRadius: radius.md,
    borderWidth: 1, borderStyle: 'solid', borderColor: c.border,
    background: c.surface, color: c.text, fontSize: 13, outline: 'none',
    fontFamily: font.sans, transition: 'border-color 0.15s',
  },
  filterClear: {
    padding: '0 6px', borderRadius: radius.sm, border: 'none',
    background: 'transparent', color: c.textMuted, cursor: 'pointer', fontSize: 16,
    flexShrink: 0,
  },
  filterClearMobile: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    height: compactControl.height, padding: 0, border: 0, flexShrink: 0,
    background: 'transparent', color: c.textMuted, cursor: 'pointer',
  },
  filterCount: { color: c.textMuted, fontSize: 12, flexShrink: 0 },
  filterError: { color: c.danger, fontSize: 12, flexShrink: 0 },
  // ── Tree view layout ──
  // The directory tree sits as a fixed-width left panel; the file list + address
  // bar + column headers fill the remaining space. `overflow: hidden` on both
  // axes keeps the layout from blowing out when the address bar or a filename
  // is very long.
  contentWrap: {
    flex: 1, display: 'flex', overflow: 'hidden', minHeight: 0,
  },
  mainArea: {
    flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0,
  },
  // Resize grab strip between the tree and the file list. flexShrink:0 so it
  // keeps its full hit width; the inner bar (splitterBar) is the visible cue.
  splitter: {
    flexShrink: 0,
    width: 6,
    cursor: 'col-resize',
    display: 'flex',
    alignItems: 'stretch',
    background: 'transparent',
    zIndex: 1,
    touchAction: 'none',
  },
  splitterBar: {
    width: 2,
    borderRadius: 1,
    transition: 'background 0.1s',
  },
  // Mobile-only full-viewport dimmer behind the fixed tree drawer.
  // z-index ladder (mobile overlays):
  //   300 backdrop / 310 tree / 320 date backdrop / 330 date sheet
  // Tree/date are mutual-exclusive in handlers so they never stack.
  treeBackdrop: {
    position: 'fixed',
    inset: 0,
    background: c.bgOverlay,
    zIndex: 300,
  },
  treeBtn: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  treeBtnActive: {
    padding: '4px 10px', borderRadius: radius.md, border: `1px solid ${c.accent}`,
    background: c.accentBg, color: c.accent, cursor: 'pointer',
    fontSize: 16, lineHeight: 1, width: 34, height: 28,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', flexShrink: 0,
  },
  // ── Column headers ──
  colHeader: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '6px 12px', borderBottom: `1px solid ${c.border}`,
    fontSize: 11.5, color: c.textMuted,
    userSelect: 'none', flexShrink: 0, fontWeight: 500, background: c.bgSubtle,
  },
  colIcon: { width: 20, flexShrink: 0 },
  colName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  colDate: { flexShrink: 0, textAlign: 'right' },
  colSize: { width: 80, flexShrink: 0, textAlign: 'right' },
  // ── List ──
  listContainer: { flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' },
  emptyState: {
    flex: 1, display: 'flex', flexDirection: 'column',
    alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  emptyText: { color: c.textMuted, fontSize: 14, margin: 0 },
  emptyHint: { color: c.textFaint, fontSize: 13, margin: 0 },
  errorContainer: {
    flex: 1, display: 'flex', flexDirection: 'column',
    alignItems: 'center', justifyContent: 'center', gap: 12,
  },
  errorText: { color: c.danger, fontSize: 13 },
  retryBtn: {
    padding: '6px 16px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer', fontSize: 13,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
  entry: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '0 12px', boxSizing: 'border-box',
    minHeight: 32, borderRadius: radius.sm, margin: '0 4px',
    transition: 'background 0.1s',
  },
  entryHover: {
    background: c.bgMuted,
  },
  icon: { fontSize: 14, width: 20, textAlign: 'center', flexShrink: 0 },
  entryNameCell: {
    flex: 1, minWidth: 0, display: 'flex',
    alignItems: 'center', gap: 4, overflow: 'hidden', boxSizing: 'border-box',
  },
  entryName: { color: c.text, fontSize: 14, fontWeight: 500, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  entryDate: {
    color: c.textMuted, fontSize: 12, textAlign: 'right',
    flexShrink: 0, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
    // Tabular digits + default tracking reads loose on short timestamps; tighten.
    letterSpacing: '-0.02em',
    fontFeatureSettings: '"tnum" 1, "kern" 1',
  },
  entryDateMobile: {
    color: c.textMuted, fontSize: 10, textAlign: 'right', flexShrink: 0,
    whiteSpace: 'nowrap', letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums',
  },
  entryMeta: { color: c.textFaint, fontSize: 12, width: 80, textAlign: 'right', flexShrink: 0 },
  deniedBadge: {
    color: c.warning, fontSize: 10, fontStyle: 'normal', fontWeight: 500,
    padding: '1px 6px', background: c.warningBg, borderRadius: radius.pill, flexShrink: 0,
  },
  // 15-minute "recent" highlight: reuse the date column, no extra badge width.
  // Semibold + tighter tracking keeps the accent signal without the chunky
  // glyph expansion of full bold.
  entryDateRecent: {
    color: c.accent, fontWeight: 600, letterSpacing: '-0.03em',
  },
  // The filename cell expands to use available space; this button sits at its
  // right edge, immediately before the fixed-width date/size columns.
  copyNameBtn: {
    padding: 0, borderRadius: radius.sm, border: 'none',
    background: 'transparent', color: c.textMuted, cursor: 'pointer',
    lineHeight: 1, width: 24, height: 24, flexShrink: 0, marginLeft: 'auto',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxSizing: 'border-box', transition: 'color 0.15s',
  },
  empty: { padding: 16, color: c.textMuted, fontSize: 13 },
  loadMore: {
    padding: '8px 12px', borderTop: `1px solid ${c.border}`,
    display: 'flex', justifyContent: 'center',
  },
  loadMoreBtn: {
    padding: '6px 24px', borderRadius: radius.md, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer', fontSize: 13,
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
  },
};

interface RowItemData {
  rows: (api.FsEntry | null)[];
  hoveredIdx: number | null;
  setHoveredIdx: (idx: number | null) => void;
  currentPath: string;
  fullAddress: string;
  copiedPath: string | null;
  copyToClipboard: (text: string, label: string) => void;
  isMobile: boolean;
  nameAlignRight: boolean;
  fileNameSerif: boolean;
  onNavigateUp: () => void;
  dragScope?: FileDragScope;
  onNavigateEntry: (entry: api.FsEntry, keep: boolean, side?: DropSide) => void;
  nowMs: number;
  gridTemplateColumns: string;
  hoverNamePad: number;
  showSizeColumn: boolean;
  showMenuColumn: boolean;
  activeMenuRelPath: string | null;
  onOpenRowMenu: (
    index: number,
    entry: api.FsEntry,
    fullPath: string,
    relPath: string,
    trigger: RowMenuTrigger,
  ) => void;
  selectedRoot: string | null;
  onAddToCollection?: (
    root: string,
    path: string,
    anchor?: HTMLElement | null,
    point?: { x: number; y: number } | null,
  ) => void;
  pinnedPathSet: Set<string>;
  pinBusy: boolean;
  onToggleRowPin?: (relPath: string) => void;
}

// Module-level row component so react-window does not treat it as a fresh
// component type every render (and remount visible rows). Mutable props such as
// the current clock are passed through itemData instead of closing over them.
const Row = ({ index, style, data }: ListChildComponentProps<RowItemData>) => {
  const {
    rows,
    hoveredIdx,
    setHoveredIdx,
    currentPath,
    fullAddress,
    copiedPath,
    copyToClipboard,
    isMobile,
    nameAlignRight,
    fileNameSerif,
    onNavigateUp,
    onNavigateEntry,
    dragScope,
    nowMs,
    gridTemplateColumns,
    hoverNamePad,
    showSizeColumn,
    showMenuColumn,
    activeMenuRelPath,
    onOpenRowMenu,
    selectedRoot,
    onAddToCollection,
    pinnedPathSet,
    pinBusy,
    onToggleRowPin,
  } = data;
  const entry = rows[index];
  const isBack = entry === null;
  const displayEntry = isBack ? null : entry as api.FsEntry;
  const isHovered = hoveredIdx === index;

  if (isBack) {
    return (
      <div
        style={{
          ...style,
          ...fileListStyles.entry,
          gridTemplateColumns,
          ...(isHovered ? fileListStyles.entryHover : {}),
        }}
        onClick={() => onNavigateUp()}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHoveredIdx(index); }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHoveredIdx(null); }}
      >
        <span style={fileListStyles.icon}><IconUpDir /></span>
        <div style={{ ...fileListStyles.entryNameCell, gridColumn: '2 / -1' }}>
          <span style={fileListStyles.entryName}>..</span>
        </div>
      </div>
    );
  }

  const sep = fullAddress.endsWith('/') ? '' : '/';
  const entryFullPath = fullAddress + sep + displayEntry!.name;
  const entryRelPath = currentPath === '/' ? `/${displayEntry!.name}` : `${currentPath}/${displayEntry!.name}`;
  const isPinnedFolder = displayEntry!.entry_type === 'directory'
    && pinnedPathSet.has(normalizePinPath(entryRelPath));
  return (
    <FileEntryListRow
      style={style}
      index={index}
      row={{
        entry: displayEntry!,
        fullPath: entryFullPath,
      }}
      isHovered={isHovered}
      onMouseEnter={() => setHoveredIdx(index)}
      onMouseLeave={() => setHoveredIdx(null)}
      dragScope={dragScope}
      onClick={(keep, side) => onNavigateEntry(displayEntry!, keep, side)}
      gridTemplateColumns={gridTemplateColumns}
      hoverNamePad={hoverNamePad}
      isMobile={isMobile}
      nowMs={nowMs}
      showRootColumn={false}
      showSizeColumn={showSizeColumn}
      showMenuColumn={showMenuColumn}
      showHoverMenuButton={!showMenuColumn}
      menuActive={activeMenuRelPath === entryRelPath}
      onOpenRowMenu={(trigger) => onOpenRowMenu(index, displayEntry!, entryFullPath, entryRelPath, trigger)}
      copiedPath={copiedPath}
      copyToClipboard={copyToClipboard}
      nameAlignRight={nameAlignRight}
      fileNameSerif={fileNameSerif}
      renderNameHoverActions={
        !displayEntry!.denied && selectedRoot
          ? displayEntry!.entry_type === 'file' && onAddToCollection
            ? () => (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddToCollection(selectedRoot, entryRelPath, e.currentTarget);
                }}
                style={fileListStyles.copyNameBtn}
                title="Add to collection"
              >
                <svg style={{ display: 'block' }} width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
                </svg>
              </button>
            )
            : displayEntry!.entry_type === 'directory' && onToggleRowPin
              ? () => (
                <button
                  type="button"
                  disabled={pinBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleRowPin(entryRelPath);
                  }}
                  style={{
                    ...fileListStyles.copyNameBtn,
                    ...(isPinnedFolder ? { color: c.accent, background: c.accentBg } : null),
                  }}
                  title={isPinnedFolder ? 'Unpin folder' : 'Pin folder to sidebar'}
                  aria-label={isPinnedFolder ? `Unpin ${displayEntry!.name}` : `Pin ${displayEntry!.name}`}
                  aria-pressed={isPinnedFolder}
                >
                  <IconPin style={{ width: 14, height: 14 }} />
                </button>
              )
              : undefined
          : undefined
      }
    />
  );
};
