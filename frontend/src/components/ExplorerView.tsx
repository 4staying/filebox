import { usePreviewFileDrag, type FileDragScope, type DropSide } from './previewFileDrag';
import { rootMappings } from '../state/rootIdentity';
import { previewRowActions } from './previewRowActions';
import type { WorkspacePreview } from '../app/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { FixedSizeList, type ListChildComponentProps } from 'react-window';
import * as api from '../api/client';
import type { RootInfo } from '../api/client';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { useIsMobile } from '../state/useIsMobile';
import { useIsCoarsePointer } from '../state/useTouchDevice';
import { c, font, radius } from '../theme';
import { CompactSelect } from './CompactSelect';
import { formatDate, formatSize, getEntryIcon, IconFolder } from './fileListShared';
import { FileRowActionMenu, type FileRowMenuAction } from './FileRowActionMenu';
import {
  isSameOrDescendant, nodeKey, normalizePinPath, parentPath, splitNodeKey,
  type DirectoryState, type ExplorerIndex, type ExplorerRow, type ExplorerSortKey,
} from './explorerTree';
import { directoryErrorMessage, PAGE_LIMIT } from './useExplorerLoader';
import { useExplorerExpansion } from './useExplorerExpansion';
import { useExplorerViewport } from './useExplorerViewport';
import { useExplorerNavigation } from './useExplorerNavigation';
import { ExplorerTrail, OpenFolder, type ExplorerLayout } from './ExplorerTrail';
import {
  IconCheck,
  IconClipboard,
  IconCollection,
  IconDownload,
  IconMoreVertical,
  IconPin,
} from './icons';
import { FileDownloadLink } from './FileDownloadLink';

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_SLOP = 8;

interface Props {
  agentId: string;
  roots: RootInfo[];
  active: boolean;
  /** Shared browse position owned by App (the same source FileBrowser is
   *  controlled by). When it changes, Explorer reveals that directory in the
   *  tree: expands its ancestors, selects the node, and scrolls to it. */
  currentDir: { root: string; path: string } | null;
  /** Report the directory the user is browsing in the tree (expanding a
   *  folder or opening a file) so the shared position — and thus the Files
   *  view — follows the Explorer selection. */
  onNavigateDir: (root: string, path: string) => void;
  /** Imperative "locate a folder here" request (search jump in Explorer
   *  mode). Bumping `nonce` re-arms the pending locate notice even when the
   *  target folder is the one already revealed; the notice fires on the
   *  next reveal settle ("Located the folder." or the nearest-available
   *  fallback). Mirrors the navRequest nonce pattern. */
  locateRequest?: { nonce: number } | null;
  onFileSelect: WorkspacePreview['openFile'];
  canOpenOther?: boolean;
  onAddToCollection?: (
    root: string,
    path: string,
    anchor?: HTMLElement | null,
    point?: { x: number; y: number } | null,
  ) => void;
  onRootsChange?: () => void | Promise<void>;
}

const EXPLORER_SORT_KEY_STORAGE = 'filebox.explorerSortKey';
const EXPLORER_SORT_ASC_STORAGE = 'filebox.explorerSortAsc';
function isPendingAgentUpdate(value: unknown): boolean {
  return (
    typeof value === 'object'
    && value !== null
    && 'state' in value
    && value.state === 'pending_agent_reconnect'
  );
}

export function ExplorerView(props: Props) {
  // Requests, cache, pins and viewport belong to a single agent. Changing
  // views preserves this instance. Changing agents discards it atomically.
  return <AgentExplorer key={props.agentId} {...props} />;
}

function AgentExplorer({
  agentId,
  roots,
  active,
  currentDir,
  locateRequest,
  onNavigateDir,
  onFileSelect,
  canOpenOther = false,
  onAddToCollection,
  onRootsChange,
}: Props) {
  const isMobile = useIsMobile();
  const isCoarsePointer = useIsCoarsePointer();
  const useRowMenuButton = isMobile || isCoarsePointer;
  const rowHeight = isMobile ? 38 : 30;
  const rootsSignature = JSON.stringify(roots.map((root) => [
    root.name,
    root.path_display,
    root.enabled,
    root.pinned_folders,
  ]));
  const enabledRoots = useMemo(
    () => roots.filter((root) => root.enabled),
    // Agent RTT/telemetry refreshes replace the roots array even when its
    // Explorer-visible structure is identical.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootsSignature],
  );
  const firstRootKey = enabledRoots[0] ? nodeKey(enabledRoots[0].name, '/') : null;
  const [selection, setSelectedId] = useState<string | null>(firstRootKey);
  const selectedRoot = selection && splitNodeKey(selection).root;
  const selectedId = enabledRoots.some(root => root.name === selectedRoot) ? selection : firstRootKey;
  const [notice, setNotice] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<ExplorerSortKey>(() => {
    try {
      return localStorage.getItem(EXPLORER_SORT_KEY_STORAGE) === 'modified'
        ? 'modified'
        : 'name';
    } catch {
      return 'name';
    }
  });
  const [sortAsc, setSortAsc] = useState(() => {
    try {
      return localStorage.getItem(EXPLORER_SORT_ASC_STORAGE) !== '0';
    } catch {
      return true;
    }
  });
  const [pinBusyIds, setPinBusyIds] = useState<Set<string>>(new Set());
  const pinBusyRef = useRef<Set<string>>(new Set());
  const pinQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const mountedRef = useRef(true);
  const noticeTimerRef = useRef<number | null>(null);
  const [rowMenu, setRowMenu] = useState<{
    row: Extract<ExplorerRow, { kind: 'node' }>;
    anchorEl?: HTMLElement | null;
    point?: { x: number; y: number };
  } | null>(null);
  const [rowMenuCopied, setRowMenuCopied] = useState(false);
  const [rowMenuError, setRowMenuError] = useState<string | null>(null);
  const rowMenuCloseTimerRef = useRef<number | null>(null);
  const rowMenuSessionRef = useRef(0);
  const currentKey = currentDir ? nodeKey(currentDir.root, currentDir.path) : null;
  const locateNonce = locateRequest?.nonce ?? null;
  const { copiedPath, copyToClipboard } = useCopyToClipboard();

  const closeRowMenu = useCallback(() => {
    rowMenuSessionRef.current += 1;
    if (rowMenuCloseTimerRef.current !== null) {
      window.clearTimeout(rowMenuCloseTimerRef.current);
      rowMenuCloseTimerRef.current = null;
    }
    setRowMenu(null);
    setRowMenuCopied(false);
    setRowMenuError(null);
  }, []);

  const openRowMenu = useCallback(
    (
      row: Extract<ExplorerRow, { kind: 'node' }>,
      trigger: { anchorEl?: HTMLElement | null; point?: { x: number; y: number } },
    ) => {
      if (rowMenuCloseTimerRef.current !== null) {
        window.clearTimeout(rowMenuCloseTimerRef.current);
        rowMenuCloseTimerRef.current = null;
      }
      rowMenuSessionRef.current += 1;
      setRowMenuCopied(false);
      setRowMenuError(null);
      setRowMenu((prev) => {
        if (prev && trigger.anchorEl && prev.anchorEl === trigger.anchorEl) {
          return null;
        }
        return { row, anchorEl: trigger.anchorEl, point: trigger.point };
      });
    },
    [],
  );

  // The workspace replaces onFileSelect when the Agent registers again.
  // Drop stale actions even if the replacement exposes the same root names.
  const mappings = rootMappings(roots);
  const dragScope = useMemo(() => active
    ? { agentId, mapping: mappings, openFile: onFileSelect }
    : undefined, [active, agentId, mappings, onFileSelect]);
  useLayoutEffect(() => closeRowMenu, [agentId, active, mappings, onFileSelect, closeRowMenu]);
  useEffect(() => {
    try {
      localStorage.setItem(EXPLORER_SORT_KEY_STORAGE, sortBy);
      localStorage.setItem(EXPLORER_SORT_ASC_STORAGE, sortAsc ? '1' : '0');
    } catch {
      // Storage may be unavailable in hardened/private browser contexts.
    }
  }, [sortAsc, sortBy]);

  const pinnedIds = useMemo(() => {
    const ids = new Set<string>();
    roots.forEach((root) => {
      root.pinned_folders.forEach((path) => {
        ids.add(nodeKey(root.name, normalizePinPath(path)));
      });
    });
    return ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootsSignature]);

  const showNotice = useCallback((
    message: string | null,
    autoDismissMs?: number,
  ) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(message);
    if (message && autoDismissMs) {
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice(null);
        noticeTimerRef.current = null;
      }, autoDismissMs);
    }
  }, []);

  const { expanded, nodes, rows, visible, actions } =
    useExplorerExpansion(agentId, enabledRoots, active, showNotice, sortBy, sortAsc);
  const selectedNode = useMemo(() => rows.find(selectedId), [rows, selectedId]);
  const { viewportRef, listRef, height, layout, trailId, onScroll } =
    useExplorerViewport(rows, selectedId, rowHeight, visible, active);
  const { navigateHere, stop, cancel, finding } = useExplorerNavigation({
    currentKey, nonce: locateNonce, ready: active && height > 0, rows, nodes, actions,
    listRef, select: setSelectedId, onNavigateDir, showNotice,
  });

  const toggleDirectory = useCallback((root: string, path: string) => {
    if (!expanded.has(nodeKey(root, path))) return actions.expand(root, path);
    if (currentKey && isSameOrDescendant(currentKey, root, path)) stop();
    actions.collapse(root, path);
    setSelectedId(nodeKey(root, path));
    return false;
  }, [actions, currentKey, expanded, stop]);

  const selectNodeAt = useCallback((index: number) => {
    const candidate = rows.at(index);
    if (!candidate || candidate.kind !== 'node') return;
    setSelectedId(candidate.id);
    listRef.current?.scrollToItem(index, 'smart');
  }, [listRef, rows]);

  const activateNode = useCallback((row: Extract<ExplorerRow, { kind: 'node' }>, keep = false, side?: DropSide) => {
    setSelectedId(row.id);
    if (row.denied) return;
    if (row.isDirectory) {
      const opened = toggleDirectory(row.root, row.path);
      // Directory sync: expanding a folder makes it the shared current
      // directory (the Files view follows). Collapsing does not move the
      // position — the user is just tucking the branch away.
      if (opened) navigateHere(row.root, row.path);
    } else if (row.entry) {
      // Opening a file also moves the shared position to its parent
      // directory, so switching to Files shows the file in the list (and the
      // preview ←/→ keyboard navigation works there).
      navigateHere(row.root, parentPath(row.path));
      if (side) onFileSelect(row.root, row.path, row.entry, { mode: 'drop', side });
      else if (keep) onFileSelect(row.root, row.path, row.entry, { mode: 'keep' });
      else onFileSelect(row.root, row.path, row.entry);
    }
  }, [onFileSelect, navigateHere, toggleDirectory]);

  const handleTreeKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('button') && !event.key.startsWith('Arrow')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = rows.adjacent(selectedNode?.index, delta);
      if (next) {
        selectNodeAt(next.index);
        // Selection sync: highlighting a directory in the tree moves the
        // shared browse position too, so the Files view follows the
        // highlighted folder (mirrors expand/open sync above). Files don't
        // move the position — they're only opened via Enter.
        if (next.row.isDirectory && !next.row.denied) {
          navigateHere(next.row.root, next.row.path);
        }
      }
      return;
    }
    if (!selectedNode) return;
    const row = selectedNode.row;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activateNode(row);
      return;
    }
    if (event.key === 'ArrowRight' && row.isDirectory) {
      event.preventDefault();
      if (!row.expanded) {
        if (!row.denied && actions.expand(row.root, row.path)) navigateHere(row.root, row.path);
      } else {
        const child = rows.at(selectedNode.index + 1);
        if (child?.kind === 'node' && child.depth === row.depth + 1) {
          selectNodeAt(selectedNode.index + 1);
          // Selection sync: moving into the first child highlights it, and
          // highlighting a directory moves the shared position.
          if (child.isDirectory && !child.denied) navigateHere(child.root, child.path);
        }
      }
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.isDirectory && row.expanded) {
        toggleDirectory(row.root, row.path);
        return;
      }
      if (!row.isRoot) {
        const parentId = nodeKey(row.root, parentPath(row.path));
        const parent = rows.find(parentId);
        if (parent) {
          selectNodeAt(parent.index);
          // Selection sync: the parent is a directory by construction, so
          // highlighting it moves the shared position to it.
          navigateHere(row.root, parentPath(row.path));
        }
      }
    }
  }, [
    activateNode,
    toggleDirectory,
    actions,
    navigateHere,
    rows,
    selectNodeAt,
    selectedNode,
  ]);

  const handleCopy = useCallback(async (path: string, label: string) => {
    const copied = await copyToClipboard(path, label);
    if (!copied) {
      showNotice('Unable to copy the path. Check browser clipboard permission and retry.', 4_000);
    }
  }, [copyToClipboard, showNotice]);

  const handlePin = useCallback(async (
    row: Extract<ExplorerRow, { kind: 'node' }>,
  ) => {
    if (!row.isDirectory || row.denied || pinBusyRef.current.has(row.id)) return;
    const pinned = pinnedIds.has(row.id);
    pinBusyRef.current.add(row.id);
    setPinBusyIds(new Set(pinBusyRef.current));
    const previous = pinQueuesRef.current.get(row.root);
    showNotice(
      previous
        ? `${pinned ? 'Unpin' : 'Pin'} for ${row.label} queued…`
        : `${pinned ? 'Unpinning' : 'Pinning'} ${row.label}…`,
    );
    const operation = (previous ?? Promise.resolve()).then(async () => {
      if (!mountedRef.current) return;
      showNotice(`${pinned ? 'Unpinning' : 'Pinning'} ${row.label}…`);
      try {
        const result = await api.patchRoot(agentId, row.root, pinned
          ? { pin_remove: normalizePinPath(row.path) }
          : { pin_add: normalizePinPath(row.path) });
        await onRootsChange?.();
        if (!mountedRef.current) return;
        if (isPendingAgentUpdate(result)) {
          showNotice(
            `${row.label} will be ${pinned ? 'unpinned' : 'pinned'} when the Agent reconnects.`,
            4_000,
          );
        } else {
          showNotice(`${row.label} ${pinned ? 'unpinned' : 'pinned'}.`, 1_800);
        }
      } catch (error: unknown) {
        if (!mountedRef.current) return;
        showNotice(
          `${pinned ? 'Unpin' : 'Pin'} failed: ${directoryErrorMessage(error)} `
          + 'Use the pin button to retry.',
          5_000,
        );
      } finally {
        pinBusyRef.current.delete(row.id);
        if (mountedRef.current) setPinBusyIds(new Set(pinBusyRef.current));
      }
    });
    pinQueuesRef.current.set(row.root, operation);
    try {
      await operation;
    } finally {
      if (pinQueuesRef.current.get(row.root) === operation) {
        pinQueuesRef.current.delete(row.root);
      }
    }
  }, [agentId, onRootsChange, pinnedIds, showNotice]);

  const refreshCurrentBranch = useCallback(() => {
    const fallbackRoot = enabledRoots[0];
    if (!fallbackRoot) return;
    const selected = selectedNode?.row;
    const root = selected?.root ?? fallbackRoot.name;
    const directory = selected
      ? (selected.isDirectory ? selected.path : parentPath(selected.path))
      : '/';
    actions.refresh(root, directory);
  }, [actions, enabledRoots, selectedNode]);

  const jumpToFolder = (root: string, path: string) => {
    const target = rows.find(nodeKey(root, path));
    if (!target) return;
    setSelectedId(target.row.id);
    listRef.current?.scrollToItem(target.index, 'start');
    navigateHere(root, path);
    viewportRef.current?.focus({ preventScroll: true });
  };

  const collapseTrail = (root: string, path: string) => {
    const target = rows.find(nodeKey(root, path));
    if (!target?.row.expanded) return;
    toggleDirectory(root, path);
    listRef.current?.scrollToItem(target.index, 'smart');
    viewportRef.current?.focus({ preventScroll: true });
  };

  const collapseOthers = (root: string, path: string) => {
    actions.collapseOthers(root, path);
    const selected = selectedNode?.row;
    const keepFile = selected && !selected.isDirectory && selected.root === root && parentPath(selected.path) === path;
    if (!keepFile) setSelectedId(nodeKey(root, path));
    navigateHere(root, path);
    viewportRef.current?.focus({ preventScroll: true });
  };

  const collapseAll = () => {
    stop();
    actions.collapseAll();
    setSelectedId(firstRootKey);
    listRef.current?.scrollTo(0);
    showNotice(null);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      rowMenuSessionRef.current += 1;
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (rowMenuCloseTimerRef.current !== null) window.clearTimeout(rowMenuCloseTimerRef.current);
    };
  }, []);

  const rowMenuActions = useMemo<FileRowMenuAction[]>(() => {
    if (!rowMenu) return [];
    const target = rowMenu.row;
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
          void copyToClipboard(target.fullPath, `explorer-menu-${target.id}`).then((ok) => {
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

    if (target.entry?.entry_type === 'file' && !target.denied) {
      for (const action of previewRowActions(canOpenOther)) {
        actions = [...actions, {
          ...action,
          onSelect: () => {
            closeRowMenu();
            onFileSelect(target.root, target.path, target.entry!, { mode: action.id });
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
            closeRowMenu();
            onAddToCollection(target.root, target.path, null, point);
          },
        }];
      }
      actions = [...actions, {
        kind: 'download',
        id: 'download',
        label: 'Download',
        icon: <IconDownload style={{ width: 15, height: 15 }} />,
        agentId,
        root: target.root,
        path: target.path,
        onAfterClick: closeRowMenu,
      }];
    }

    if (target.isDirectory && !target.denied) {
      const pinned = pinnedIds.has(target.id);
      const pinBusy = pinBusyIds.has(target.id);
      actions = [...actions, {
        kind: 'button',
        id: 'pin-folder',
        label: pinBusy
          ? (pinned ? 'Unpinning…' : 'Pinning…')
          : (pinned ? 'Unpin from sidebar' : 'Pin to sidebar'),
        icon: <IconPin style={{ width: 15, height: 15 }} />,
        active: pinned,
        disabled: pinBusy,
        onSelect: () => {
          closeRowMenu();
          void handlePin(target);
        },
      }];
    }

    return actions;
  }, [
    canOpenOther, onFileSelect,
    rowMenu,
    rowMenuCopied,
    copyToClipboard,
    closeRowMenu,
    onAddToCollection,
    agentId,
    pinnedIds,
    pinBusyIds,
    handlePin,
  ]);

  const rowData = useMemo<ExplorerRowData>(() => ({
    agentId,
    rows,
    nodes,
    layout,
    selectedId,
    isMobile,
    useRowMenuButton,
    activeMenuId: rowMenu?.row.id ?? null,
    copiedPath,
    pinnedIds,
    pinBusyIds,
    onActivate: activateNode,
    dragScope,
    onRetry: actions.retry,
    onCancel: cancel,
    onLoadMore: actions.append,
    onCopy: handleCopy,
    onPin: handlePin,
    onAddToCollection,
    onOpenRowMenu: openRowMenu,
  }), [
    activateNode,
    dragScope,
    agentId,
    copiedPath,
    cancel,
    handleCopy,
    handlePin,
    isMobile,
    useRowMenuButton,
    rowMenu?.row.id,
    onAddToCollection,
    openRowMenu,
    pinnedIds,
    pinBusyIds,
    nodes,
    layout,
    rows,
    actions,
    selectedId,
  ]);

  const refreshing = [...nodes.values()].find(state => state.refreshing);
  const progress = refreshing?.progress;
  const status = finding ? `Finding folder… ${nodes.get(finding)?.items.length} checked`
    : refreshing ? (progress ? `Refreshing… ${progress.loaded} / ${progress.limit}` : 'Refreshing…')
    : notice;

  return (
    <div style={styles.container}>
      <div style={{ ...styles.toolbar, ...(layout === 'tiny' ? styles.narrowToolbar : {}) }}>
        <div style={styles.titleBlock}>
          {status && (
            <div style={styles.notice} role="status">
              <span style={styles.noticeText} title={status}>{status}</span>
              {finding || refreshing ? (
                <button type="button" style={styles.inlineButton} onClick={() => {
                  if (!finding) return actions.cancelRefresh();
                  const parent = splitNodeKey(finding);
                  cancel(parent.root, parent.path);
                }}>Cancel</button>
              ) : (
                <button type="button" onClick={() => showNotice(null)} style={styles.noticeDismiss}
                  aria-label="Dismiss Explorer message">×</button>
              )}
            </div>
          )}
          {!status && layout !== 'tiny' && <span style={styles.title}>Explorer</span>}
          {!status && (layout === 'wide' || layout === 'medium') && (
            <span style={styles.openCount} title="Older branches fold automatically when space is needed">
              {expanded.size} open
            </span>
          )}
        </div>
        {layout === 'wide' && <span style={styles.sortLabel}>Sort by</span>}
        <div style={{ display: status && layout !== 'wide' ? 'none' : 'contents' }}>
          <CompactSelect
            compact={isMobile}
            frameStyle={{ width: 90, flexShrink: layout === 'tiny' ? 1 : 0 }}
            value={sortBy}
            onChange={(event) => setSortBy(event.target.value as ExplorerSortKey)}
            style={isMobile ? { fontSize: 11.5, color: c.textSecondary }
              : { ...styles.sortSelect, ...(layout === 'tiny' ? { minWidth: 0, flexShrink: 1 } : {}) }}
            aria-label="Sort Explorer by"
            title="Sort Explorer by"
          >
            <option value="name">Name</option>
            <option value="modified">Modified</option>
          </CompactSelect>
          <button
            type="button"
            onClick={() => setSortAsc((current) => !current)}
            style={styles.toolbarButton}
            title={sortAsc ? 'Sort descending' : 'Sort ascending'}
            aria-label={sortAsc ? 'Sort descending' : 'Sort ascending'}
          >
            <SortDirectionIcon ascending={sortAsc} />
          </button>
        </div>
        <button
          type="button"
          onClick={refreshCurrentBranch}
          style={styles.toolbarButton}
          title="Refresh selected folder and its parent"
          disabled={enabledRoots.length === 0}
        >
          <RefreshIcon />
        </button>
        <button
          type="button"
          onClick={collapseAll}
          style={{
            ...styles.toolbarButton,
            ...(layout === 'wide' || layout === 'medium' ? styles.collapseButton : {}),
            opacity: expanded.size ? 1 : 0.5,
          }}
          title="Collapse all folders"
          disabled={expanded.size === 0}
        >
          <CollapseIcon />
          {(layout === 'wide' || layout === 'medium') && 'Collapse all'}
        </button>
      </div>
      <ExplorerTrail
        id={trailId}
        openCount={expanded.size}
        rootCount={enabledRoots.length}
        layout={layout}
        onJump={jumpToFolder}
        onCollapse={collapseTrail}
        onKeep={collapseOthers}
      />
      <div
        ref={viewportRef}
        style={styles.viewport}
        role="tree"
        tabIndex={0}
        aria-label="File Explorer"
        aria-activedescendant={selectedNode ? `explorer-row-${selectedNode.index}` : undefined}
        onFocus={() => {
          if (!selectedId && rows.length) selectNodeAt(0);
        }}
        onKeyDown={handleTreeKeyDown}
      >
        {enabledRoots.length === 0 ? (
          <div style={styles.empty}>
            <span>No roots configured.</span>
            <span style={styles.emptyHint}>Add a root in Settings.</span>
          </div>
        ) : (
          <FixedSizeList
            ref={listRef}
            height={height}
            style={styles.list}
            itemCount={rows.length}
            itemSize={rowHeight}
            itemData={rowData}
            itemKey={(index, data) => data.rows.at(index)!.id}
            width="100%"
            overscanCount={8}
            onScroll={onScroll}
          >
            {ExplorerVirtualRow}
          </FixedSizeList>
        )}
      </div>
      {rowMenu && rowMenuActions.length > 0 && (
        <FileRowActionMenu
          entry={rowMenu.row.entry ?? {
            name: rowMenu.row.label,
            entry_type: rowMenu.row.isDirectory ? 'directory' : 'file',
            size: null,
            modified: null,
            denied: rowMenu.row.denied,
          }}
          fullPath={rowMenu.row.fullPath}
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

interface ExplorerRowData {
  agentId: string;
  rows: ExplorerIndex;
  nodes: Map<string, DirectoryState>;
  layout: ExplorerLayout;
  selectedId: string | null;
  isMobile: boolean;
  useRowMenuButton: boolean;
  activeMenuId: string | null;
  copiedPath: string | null;
  pinnedIds: Set<string>;
  pinBusyIds: Set<string>;
  dragScope?: FileDragScope;
  onActivate: (row: Extract<ExplorerRow, { kind: 'node' }>, keep?: boolean, side?: DropSide) => void;
  onRetry: (root: string, path: string, append: boolean) => void;
  onCancel: (root: string, path: string) => void;
  onLoadMore: (root: string, path: string) => void;
  onCopy: (path: string, label: string) => void;
  onPin: (row: Extract<ExplorerRow, { kind: 'node' }>) => void;
  onAddToCollection?: (
    root: string,
    path: string,
    anchor?: HTMLElement | null,
    point?: { x: number; y: number } | null,
  ) => void;
  onOpenRowMenu: (
    row: Extract<ExplorerRow, { kind: 'node' }>,
    trigger: { anchorEl?: HTMLElement | null; point?: { x: number; y: number } },
  ) => void;
}

function ExplorerVirtualRow({
  index,
  style,
  data,
}: ListChildComponentProps<ExplorerRowData>) {
  const [hovered, setHovered] = useState(false);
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

  const row = data.rows.at(index)!;
  const { startDrag, captureClick } = usePreviewFileDrag(data.dragScope,
    !data.isMobile && row.kind === 'node' && row.entry?.entry_type === 'file' && !row.denied ? row.id : null);
  const wide = data.layout === 'wide';
  const indent = wide ? 20 : 16;
  const depth = Math.min(row.depth, wide ? 14 : data.layout === 'medium' ? 10 : data.layout === 'compact' ? 6 : 3);
  const paddingLeft = 6 + depth * indent;
  const guides = depth > 0 && (
    <span aria-hidden style={{
      position: 'absolute', inset: '0 auto 0 16px', pointerEvents: 'none',
      width: depth * indent,
      background: `repeating-linear-gradient(to right, ${c.border} 0 1px, transparent 1px ${indent}px)`,
    }}>
      <span style={{
        position: 'absolute', top: 0, bottom: 0, right: 0, width: indent - 1,
        borderLeft: `1px solid ${c.textFaint}`,
      }}>
        <span style={{ position: 'absolute', top: '50%', left: 0, width: indent - 9, borderTop: `1px solid ${c.textFaint}` }} />
      </span>
    </span>
  );
  if (row.kind === 'loading') {
    return (
      <div
        style={{
          ...style,
          ...styles.messageRow,
          paddingLeft: paddingLeft + 22,
        }}
        role="status"
      >
        {guides}
        <span style={styles.inlineSpinner} />
        <span style={styles.loadingText}>{row.message}</span>
        <button
          type="button"
          onClick={() => data.onCancel(row.root, row.parentPath)}
          style={styles.inlineButton}
        >
          Cancel
        </button>
      </div>
    );
  }
  if (row.kind === 'message') {
    return (
      <div
        style={{
          ...style,
          ...styles.messageRow,
          paddingLeft: paddingLeft + 22,
        }}
        role="alert"
      >
        {guides}
        <span style={styles.errorText} title={row.message}>{row.message}</span>
        {row.retryable && (
          <button
            type="button"
            onClick={() => data.onRetry(row.root, row.parentPath, row.append)}
            style={styles.inlineButton}
          >
            Retry
          </button>
        )}
      </div>
    );
  }
  if (row.kind === 'load-more') {
    return (
      <div
        style={{
          ...style,
          ...styles.messageRow,
          paddingLeft: paddingLeft + 22,
        }}
      >
        {guides}
        {row.loading ? (
          <>
            <span style={styles.inlineSpinner} />
            <span style={styles.loadingText}>Loading more…</span>
            <button
              type="button"
              onClick={() => data.onCancel(row.root, row.parentPath)}
              style={styles.inlineButton}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => data.onLoadMore(row.root, row.parentPath)}
            style={styles.loadMoreButton}
          >
            Load {PAGE_LIMIT} more…
          </button>
        )}
      </div>
    );
  }

  const selected = data.selectedId === row.id;
  const menuActive = data.activeMenuId === row.id;
  const directory = row.expanded ? data.nodes.get(row.id) : null;
  // Reserve the compact row menu so hovering a deeply indented filename
  // cannot replace its drag target with a strip of inline actions.
  const useMenuBtn = data.useRowMenuButton || data.layout === 'tiny' || data.layout === 'compact';
  const showInlineActions = !useMenuBtn && !row.denied && (selected || hovered);
  const canOpenMenu = !row.denied;
  const canPin = row.isDirectory && !row.denied;
  const pinned = data.pinnedIds.has(row.id);
  const pinBusy = data.pinBusyIds.has(row.id);
  const canDownload = row.entry?.entry_type === 'file' && !row.denied;
  const canCollect = !!(
    data.onAddToCollection
    && row.entry?.entry_type === 'file'
    && !row.denied
  );

  return (
    <div
      id={`explorer-row-${index}`}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={selected}
      aria-expanded={row.isDirectory ? row.expanded : undefined}
      style={{
        ...style,
        ...styles.nodeRow,
        paddingLeft,
        ...(row.isRoot ? styles.rootRow : row.expanded ? styles.openRow : {}),
        ...(selected ? styles.nodeSelected : (hovered || menuActive) ? styles.nodeHovered : {}),
        ...(row.denied ? styles.nodeDenied : {}),
      }}
      onPointerDownCapture={event => startDrag(event, row.label, side => data.onActivate(row, false, side))}
      onClickCapture={captureClick}
      onClick={event => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        data.onActivate(row, event.detail >= 2);
      }}
      onContextMenu={(event) => {
        if (!canOpenMenu) return;
        event.preventDefault();
        data.onOpenRowMenu(row, { point: { x: event.clientX, y: event.clientY } });
      }}
      onPointerDown={(event) => {
        suppressClickRef.current = false;
        if (!canOpenMenu || event.pointerType !== 'touch') return;
        cancelLongPress();
        const startX = event.clientX;
        const startY = event.clientY;
        const pointerId = event.pointerId;
        const timer = window.setTimeout(() => {
          pressRef.current = null;
          suppressClickRef.current = true;
          try { navigator.vibrate?.(10); } catch { /* ignore */ }
          data.onOpenRowMenu(row, { point: { x: startX, y: startY } });
        }, LONG_PRESS_MS);
        pressRef.current = { timer, startX, startY, pointerId };
      }}
      onPointerMove={(event) => {
        const p = pressRef.current;
        if (!p || event.pointerId !== p.pointerId) return;
        if (Math.hypot(event.clientX - p.startX, event.clientY - p.startY) > LONG_PRESS_MOVE_SLOP) {
          cancelLongPress();
        }
      }}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHovered(true); }}
      onPointerLeave={(event) => { if (event.pointerType === 'mouse') setHovered(false); }}
      title={row.fullPath}
    >
      {guides}
      {row.isDirectory ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (!row.denied) data.onActivate(row);
          }}
          style={{ ...styles.chevronButton, color: row.expanded ? c.accent : c.textSecondary }}
          aria-label={row.expanded ? `Collapse ${row.label}` : `Expand ${row.label}`}
          disabled={row.denied}
        >
          {row.loading ? <span style={styles.spinner} /> : <Chevron open={row.expanded} />}
        </button>
      ) : (
        <span style={styles.chevronSpacer} />
      )}
      <span style={styles.entryIcon}>
        {row.expanded ? <OpenFolder /> : row.entry ? getEntryIcon(row.entry) : <IconFolder />}
      </span>
      <span style={{
        ...styles.nodeLabel,
        fontWeight: row.isRoot || row.expanded ? 600 : row.isDirectory ? 500 : 400,
        color: selected || row.expanded ? c.accentHover : c.text,
      }}>
        {row.label}
      </span>
      {directory?.loaded && !directory.error && !directory.loading && (
        <span style={styles.count} title={`${directory.items.length} items loaded`}>
          {directory.items.length}{directory.nextCursor ? '+' : ''}
        </span>
      )}
      {row.denied && <span style={styles.deniedBadge}>denied</span>}
      {wide && !row.denied && (
        <span style={styles.details}>
          <span>{row.entry?.size != null && !row.isDirectory ? formatSize(row.entry.size) : ''}</span>
          <span>{row.entry?.modified && Number.isFinite(Date.parse(row.entry.modified)) ? formatDate(row.entry.modified) : ''}</span>
        </span>
      )}
      {useMenuBtn ? (
        canOpenMenu && (
          <span style={styles.actions}>
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                data.onOpenRowMenu(row, { anchorEl: event.currentTarget });
              }}
              style={{
                ...styles.rowMenuButton,
                ...(menuActive ? styles.actionButtonActive : null),
              }}
              aria-label={`Actions for ${row.label}`}
              aria-haspopup="menu"
              aria-expanded={menuActive || undefined}
              title="More actions"
            >
              <IconMoreVertical style={{ width: 14, height: 14 }} />
            </button>
          </span>
        )
      ) : (wide || showInlineActions) && (
        <span style={{ ...styles.actions, ...(wide ? styles.actionSlot : {}) }}>
          {showInlineActions && canDownload && (
            <FileDownloadLink
              agentId={data.agentId}
              root={row.root}
              path={row.path}
              style={styles.actionButton}
              title="Download file"
              aria-label={`Download ${row.label}`}
            >
              <DownloadIcon />
            </FileDownloadLink>
          )}
          {showInlineActions && canPin && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void data.onPin(row);
              }}
              style={{
                ...styles.actionButton,
                ...(pinned ? styles.actionButtonActive : {}),
                ...(pinBusy ? styles.actionButtonDisabled : {}),
              }}
              title={pinBusy
                ? `${pinned ? 'Unpinning' : 'Pinning'}…`
                : pinned
                  ? 'Unpin folder'
                  : 'Pin folder to sidebar'}
              aria-label={`${pinned ? 'Unpin' : 'Pin'} ${row.label}`}
              aria-pressed={pinned}
              disabled={pinBusy}
            >
              {pinBusy ? <span style={styles.inlineSpinner} /> : <IconPin />}
            </button>
          )}
          {showInlineActions && canCollect && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                data.onAddToCollection?.(row.root, row.path, event.currentTarget);
              }}
              style={styles.actionButton}
              title="Add to collection"
              aria-label={`Add ${row.label} to collection`}
            >
              <AddIcon />
            </button>
          )}
          {showInlineActions && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void data.onCopy(row.fullPath, row.id);
              }}
              style={{
                ...styles.actionButton,
                ...(data.copiedPath === row.id ? { color: c.success } : null),
              }}
              title={data.copiedPath === row.id ? 'Copied!' : 'Copy full path'}
              aria-label={`Copy full path for ${row.label}`}
            >
              {data.copiedPath === row.id ? <CheckIcon /> : <CopyIcon />}
            </button>
          )}
        </span>
      )}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      style={{
        display: 'block',
        width: 12,
        height: 12,
        transform: open ? 'rotate(90deg)' : 'none',
      }}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
    >
      <path
        d="M6 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg style={styles.svg} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M12 8a4 4 0 1 1-1.2-2.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M12 3.5v3H9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SortDirectionIcon({ ascending }: { ascending: boolean }) {
  return (
    <svg style={styles.svg} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d={ascending ? 'M8 13V3M4.5 6.5 8 3l3.5 3.5' : 'M8 3v10m-3.5-3.5L8 13l3.5-3.5'}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CollapseIcon() {
  return (
    <svg style={styles.svg} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="m4 2 4 3 4-3M3 8h10m-9 6 4-3 4 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function AddIcon() {
  return (
    <svg style={styles.svgSmall} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg style={styles.svgSmall} viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="3" y="4" width="9" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.5 4V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg style={styles.svgSmall} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="m3.5 8.5 3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg style={styles.svgSmall} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 2.5v7M4.5 6.5 8 10l3.5-3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 12.5h10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

const styles: Record<string, CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    background: c.bg,
    color: c.text,
    fontFamily: font.sans,
  },
  toolbar: {
    height: 45,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '0 10px 0 12px',
    borderBottom: `1px solid ${c.border}`,
    boxSizing: 'border-box',
  },
  narrowToolbar: {
    padding: '0 4px', gap: 3,
  },
  titleBlock: {
    display: 'flex',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
  },
  openCount: {
    marginLeft: 10, color: c.textSecondary, fontSize: 11, whiteSpace: 'nowrap',
    background: c.bgMuted, borderRadius: radius.pill, padding: '2px 7px',
    fontVariantNumeric: 'tabular-nums',
  },
  collapseButton: {
    width: 'auto', padding: '0 8px', gap: 4, fontSize: 11.5, fontFamily: font.sans,
    whiteSpace: 'nowrap', flexShrink: 0,
  },
  title: {
    fontSize: 13,
    fontWeight: 600,
    color: c.text,
  },
  sortSelect: {
    width: 90,
    height: 28,
    flexShrink: 0,
    padding: '0 2px 0 7px',
    border: `1px solid ${c.border}`,
    borderRadius: radius.sm,
    background: c.bg,
    color: c.textSecondary,
    fontFamily: font.sans,
    fontSize: 11.5,
    cursor: 'pointer',
  },
  sortLabel: {
    flexShrink: 0,
    color: c.textMuted,
    fontSize: 11.5,
    whiteSpace: 'nowrap',
  },
  toolbarButton: {
    width: 30,
    flexShrink: 0,
    height: 28,
    padding: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: `1px solid ${c.border}`,
    borderRadius: radius.sm,
    background: c.bg,
    color: c.textSecondary,
    cursor: 'pointer',
  },
  notice: {
    display: 'flex', alignItems: 'center', minWidth: 0, gap: 4, color: c.textSecondary,
    fontSize: 11.5, lineHeight: 1.35, fontVariantNumeric: 'tabular-nums',
  },
  noticeText: {
    overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box',
    WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
  },
  noticeDismiss: {
    flexShrink: 0,
    marginLeft: 'auto',
    width: 24,
    height: 24,
    border: 'none',
    background: 'transparent',
    color: c.textMuted,
    cursor: 'pointer',
    fontSize: 16,
  },
  list: { overflowAnchor: 'none' },
  viewport: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    outline: 'none',
  },
  empty: {
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    color: c.textMuted,
    fontSize: 13,
  },
  emptyHint: {
    color: c.textFaint,
    fontSize: 12,
  },
  nodeRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 3,
    paddingRight: 6,
    boxSizing: 'border-box',
    cursor: 'pointer',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none',
  },
  rootRow: {
    background: c.bgSubtle, boxShadow: `inset 0 -1px ${c.border}`,
  },
  openRow: {
    background: c.bgSubtle,
  },
  nodeHovered: {
    background: c.bgMuted,
  },
  nodeSelected: {
    background: c.accentBg, boxShadow: `inset 3px 0 ${c.accent}`,
  },
  nodeDenied: {
    opacity: 0.45,
    cursor: 'not-allowed',
  },
  chevronButton: {
    width: 20,
    height: 24,
    flexShrink: 0,
    padding: 0,
    border: 'none',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.textMuted,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  },
  chevronSpacer: {
    width: 20,
    flexShrink: 0,
  },
  entryIcon: {
    width: 18,
    height: 18,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nodeLabel: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 12.5,
    color: c.text,
  },
  count: {
    marginLeft: 4, color: c.textSecondary, flexShrink: 0, padding: '1px 5px',
    fontSize: 10.5, fontVariantNumeric: 'tabular-nums', borderRadius: radius.sm, background: c.bgMuted,
  },
  details: {
    marginLeft: 'auto', display: 'grid', gridTemplateColumns: '80px 115px',
    textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums',
    color: c.textSecondary, fontSize: 11, paddingLeft: 12,
  },
  actionSlot: {
    width: 80, marginLeft: 6, justifyContent: 'flex-end',
  },
  deniedBadge: {
    flexShrink: 0,
    fontSize: 9.5,
    color: c.warning,
  },
  actions: {
    marginLeft: 'auto',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    flexShrink: 0,
    paddingLeft: 4,
    background: 'transparent',
  },
  actionButton: {
    width: 26,
    height: 26,
    padding: 0,
    border: 'none',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.textMuted,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowMenuButton: {
    width: 24,
    height: 24,
    padding: 0,
    border: 'none',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.textMuted,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButtonActive: {
    background: c.accentBg,
    color: c.accent,
  },
  actionButtonDisabled: {
    opacity: 0.55,
    cursor: 'wait',
  },
  messageRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    paddingRight: 8,
    boxSizing: 'border-box',
    fontSize: 11,
  },
  errorText: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: c.danger,
  },
  loadingText: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: c.textMuted,
  },
  inlineButton: {
    flexShrink: 0,
    border: 'none',
    background: 'transparent',
    color: c.accent,
    cursor: 'pointer',
    fontSize: 11,
  },
  loadMoreButton: {
    border: 'none',
    background: 'transparent',
    color: c.accent,
    cursor: 'pointer',
    fontSize: 11.5,
    padding: '3px 4px',
  },
  spinner: {
    width: 9,
    height: 9,
    border: `1.5px solid ${c.border}`,
    borderTopColor: c.accent,
    borderRadius: '50%',
    animation: 'spin 0.6s linear infinite',
    boxSizing: 'border-box',
  },
  inlineSpinner: {
    width: 10,
    height: 10,
    flexShrink: 0,
    border: `1.5px solid ${c.border}`,
    borderTopColor: c.accent,
    borderRadius: '50%',
    animation: 'spin 0.6s linear infinite',
    boxSizing: 'border-box',
  },
  svg: {
    display: 'block',
    width: 16,
    height: 16,
  },
  svgSmall: {
    display: 'block',
    width: 14,
    height: 14,
  },
};
