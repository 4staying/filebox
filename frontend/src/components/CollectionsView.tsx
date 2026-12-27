import { previewRowActions } from './previewRowActions';
import type { WorkspacePreview } from '../app/navigation';
import { currentSession } from '../state/sessionScope';
import { rootIdentity, rootMappings } from '../state/rootIdentity';
import { useLatestRequest } from '../hooks/useLatestRequest';
import { isAccessDenied, statPath } from '../api/filesystem';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentInfo, CollectionInfo, CollectionItem, FsEntry } from '../api/client';
import * as api from '../api/client';
import { statToFsEntry } from '../api/client';
import { c, radius, font, toolbarHeight } from '../theme';
import { CompactSelect } from './CompactSelect';
import { TextInput } from './TextInput';
import { FileEntryList, type FileEntryListRowModel } from './FileEntryList';
import { fileListStyles, sortFileListRows, type FileListSortKey } from './fileListShared';
import type { FileRowMenuAction } from './FileRowActionMenu';
import { IconCheck, IconClipboard, IconFolder, IconTrash } from './icons';
import { selectedTab, type PreviewControls, type OpenOptions } from '../state/previewTabs';
import { useIsMobile } from '../state/useIsMobile';

interface Props {
  agent: AgentInfo;
  previewTabs: PreviewControls;
  onCollectionBrowse?: (browse: ((step: number) => boolean) | null) => void;
  onFileSelect: WorkspacePreview['openFile'];
  canOpenOther?: boolean;
  onOpenInFiles: (root: string, path: string) => void;
  onRefresh: () => void;
  /** False when parked behind mobile preview or another view. */
  active?: boolean;
}

type ItemStatus = 'ok' | 'missing' | 'denied' | 'unknown';

interface ItemMeta {
  status: ItemStatus;
  size: number | null;
  modified: string | null;
}

// Item metadata cache lives at module scope, not in component state: the
// view unmounts whenever the user switches to another sidebar view, so a
// component-held cache is wiped on every re-entry — forcing a full re-probe
// of every item (one fsStat round trip each, over the hub→agent WS channel).
// Keeping it here makes re-entry instant and limits probes to stale entries.
const META_TTL_MS = 60_000;

interface CachedMeta {
  meta: ItemMeta;
  ts: number;
}

const MAX_META_ENTRIES = 4096;
const sessionCaches = new WeakMap<AbortSignal, Map<string, CachedMeta>>();
const sessionSelectedCollections = new WeakMap<AbortSignal, Map<string, string>>();

function metadataCache() {
  const session = currentSession();
  let store = sessionCaches.get(session);
  if (!store) {
    store = new Map();
    sessionCaches.set(session, store);
  }
  return store;
}

function selectedCollectionStore() {
  const session = currentSession();
  let store = sessionSelectedCollections.get(session);
  if (!store) {
    store = new Map();
    sessionSelectedCollections.set(session, store);
  }
  return store;
}

function cacheMeta(key: string, meta: ItemMeta) {
  const store = metadataCache();
  store.delete(key);
  store.set(key, { meta, ts: Date.now() });
  if (store.size > MAX_META_ENTRIES) store.delete(store.keys().next().value!);
}

function getMeta(key: string): ItemMeta | null {
  const hit = metadataCache().get(key);
  return hit && Date.now() - hit.ts < META_TTL_MS ? hit.meta : null;
}

function basenameFromPath(path: string): string {
  const p = path.endsWith('/') && path.length > 1 ? path.replace(/\/+$/, '') : path;
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

export function CollectionsView({
  agent,
  previewTabs,
  onCollectionBrowse,
  onFileSelect,
  canOpenOther = false,
  onOpenInFiles,
  onRefresh,
  active = true,
}: Props) {
  const isMobile = useIsMobile();
  const collections = agent.collections ?? [];
  const [selectedName, setSelectedName] = useState<string | null>(() => {
    const remembered = selectedCollectionStore().get(agent.id);
    if (remembered && collections.some((c) => c.name === remembered)) return remembered;
    return collections[0]?.name ?? null;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [metaVersion, setMetaVersion] = useState(0);
  const [sortBy, setSortBy] = useState<FileListSortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);

  const toggleSort = useCallback((key: FileListSortKey) => {
    if (sortBy === key) setSortAsc((a) => !a);
    else {
      setSortBy(key);
      setSortAsc(true);
    }
  }, [sortBy]);

  useEffect(() => {
    const store = selectedCollectionStore();
    if (collections.length === 0) {
      setSelectedName(null);
      store.delete(agent.id);
      return;
    }
    if (!selectedName || !collections.some((c) => c.name === selectedName)) {
      const remembered = store.get(agent.id);
      const next = remembered && collections.some((c) => c.name === remembered)
        ? remembered
        : collections[0].name;
      setSelectedName(next);
      store.set(agent.id, next);
      return;
    }
    store.set(agent.id, selectedName);
  }, [agent.id, collections, selectedName]);

  const selected = useMemo(
    () => collections.find((c) => c.name === selectedName) ?? null,
    [collections, selectedName],
  );

  // Stable fingerprint so health polling (new agent object every ~5s) does not
  // restart metadata probes when collection items are unchanged.
  const selectedItemsKey = useMemo(() => {
    if (!selectedName) return '';
    const col = collections.find((c) => c.name === selectedName);
    if (!col) return '';
    return JSON.stringify(col.items.map(item => [item.root, item.path, item.label]));
  }, [collections, selectedName]);

  const selectedItems = useMemo(() => {
    if (!selectedName) return [] as CollectionItem[];
    return collections.find((c) => c.name === selectedName)?.items ?? [];
  // Re-read collections only when the item fingerprint changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- selectedItemsKey tracks item content
  }, [selectedName, selectedItemsKey]);

  const mappings = rootMappings(agent.roots);
  const metaKey = useMemo(() => {
    const roots = agent.roots;
    const { id, registration_id } = agent;
    return (item: CollectionItem) => JSON.stringify([registration_id, rootIdentity(id, roots, item.root), item.path]);
  // Registration changes reset stale file metadata. Health telemetry must not restart probes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id, agent.registration_id, mappings]);

  const activeTab = selectedTab(previewTabs);
  const { reportUnavailable } = previewTabs;
  const dragScope = useMemo(() => active && previewTabs.visible
    ? { agentId: agent.id, registrationId: agent.registration_id, mapping: mappings,
        openFile: onFileSelect, selection: JSON.stringify([selectedName, activeTab?.id, previewTabs.focusedPaneId]) }
    : undefined, [active, previewTabs.visible, agent.id, agent.registration_id, mappings, onFileSelect,
      selectedName, activeTab?.id, previewTabs.focusedPaneId]);

  const rawListRows: FileEntryListRowModel[] = useMemo(() => {
    if (!selected) return [];
    return selected.items.map((item) => {
      const key = metaKey(item);
      const meta = getMeta(key);
      const name = item.label?.trim() || basenameFromPath(item.path);
      const status = meta?.status ?? 'unknown';
      return {
        entry: {
          name,
          entry_type: 'file' as const,
          size: meta?.size ?? null,
          modified: meta?.modified ?? null,
          denied: status === 'denied',
        },
        fullPath: `${item.root}${item.path}`,
        rootLabel: item.root,
        unavailable: status === 'missing',
        data: item,
      };
    });
  }, [selected, metaVersion, metaKey]);

  // Even an idle, continuously mounted list must release blocked rows at TTL.
  useEffect(() => {
    let expires = Infinity;
    for (const row of rawListRows) {
      if (!row.unavailable && !row.entry.denied) continue;
      const hit = metadataCache().get(metaKey(row.data as CollectionItem));
      expires = Math.min(expires, hit ? hit.ts + META_TTL_MS : 0);
    }
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => setMetaVersion(v => v + 1), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [rawListRows, metaKey]);

  const listRows = useMemo(
    () => sortFileListRows(rawListRows, sortBy, sortAsc),
    [rawListRows, sortBy, sortAsc],
  );

  // Keep ownership only for in-flight probes. An explicit stat supersedes
  // an older background read even if that click discovers a missing file.
  const probes = useRef(new Map<string, symbol>());

  // Probe file metadata for status badges, size, and modified columns.
  // Only entries missing from the module cache or past TTL are probed, and
  // probes run with bounded concurrency instead of serially — N sequential
  // hub→agent round trips made large collections feel slow on every visit.
  useEffect(() => {
    if (selectedItems.length === 0 || agent.status !== 'online') return;
    let cancelled = false;
    const abort = new AbortController();
    const session = currentSession();

    const toProbe = selectedItems.filter((item) => {
      const key = metaKey(item);
      return !getMeta(key);
    });
    if (toProbe.length === 0) return;

    const CONCURRENCY = 8;
    let next = 0;

    (async () => {
      const workers = Array.from(
        { length: Math.min(CONCURRENCY, toProbe.length) },
        async () => {
          while (!cancelled) {
            const item = toProbe[next++];
            if (!item) return;
            const key = metaKey(item);
            if (getMeta(key)) continue;
            const probe = Symbol();
            probes.current.set(key, probe);
            try {
              const stat = await statPath(agent.id, item.root, item.path, abort.signal);
              let status: ItemStatus = 'ok';
              let size: number | null = null;
              let modified: string | null = null;
              if (!stat) {
                status = 'missing';
              } else if (stat.denied) {
                status = 'denied';
              } else if (stat.entry_type !== 'file') {
                status = 'missing';
              } else {
                size = stat.size;
                modified = stat.modified;
              }
              if (cancelled || session.aborted) return;
              if (probes.current.get(key) !== probe || getMeta(key)) continue;
              if (status !== 'ok') reportUnavailable(item.root, item.path, status === 'denied');
              cacheMeta(key, { status, size, modified });
              setMetaVersion((v) => v + 1);
            } catch (error) {
              if (!cancelled && !session.aborted && probes.current.get(key) === probe && isAccessDenied(error)) {
                reportUnavailable(item.root, item.path, true);
                cacheMeta(key, { status: 'denied', size: null, modified: null });
                setMetaVersion(v => v + 1);
              }
            } finally {
              if (probes.current.get(key) === probe) probes.current.delete(key);
            }
          }
        },
      );
      await Promise.all(workers);
    })();

    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [agent.id, agent.status, selectedItems, selectedItemsKey, metaKey, reportUnavailable]);

  // A cached click must supersede an older slow stat too. Cancel on changes
  // of collection, preview selection or layout, as well as on unmount.
  const selection = useLatestRequest();
  const target = useRef<string | null>(null);
  useLayoutEffect(() => selection.cancel, [
    selection, agent.id, selectedName, activeTab?.id, previewTabs.focusedPaneId, previewTabs.visible,
    agent.registration_id, active, isMobile,
  ]);
  useLayoutEffect(() => {
    if (target.current && !selectedItems.some(item => metaKey(item) === target.current)) {
      selection.cancel();
    }
  }, [selectedItems, selection, metaKey]);

  const openItem = useCallback(
    async (item: CollectionItem, opts?: OpenOptions) => {
      setError(null);
      const key = metaKey(item);
      const cached = getMeta(key);
      if (cached?.status === 'missing' || cached?.status === 'denied') {
        selection.cancel();
        setError(cached.status === 'denied' ? 'Access denied' : 'File not found');
        return;
      }
      const session = currentSession();
      const signal = selection.begin();
      target.current = key;
      try {
        let entry: FsEntry;
        if (cached?.status === 'ok') {
          // Fresh cached stat — open without another round trip.
          entry = {
            name: basenameFromPath(item.path),
            entry_type: 'file',
            size: cached.size,
            modified: cached.modified,
            denied: false,
          };
        } else {
          probes.current.delete(key);
          const stat = await statPath(agent.id, item.root, item.path, signal);
          if (signal.aborted || session.aborted) return;
          if (!stat || stat.denied || stat.entry_type !== 'file') {
            reportUnavailable(item.root, item.path, !!stat?.denied);
            cacheMeta(key, { status: stat?.denied ? 'denied' : 'missing', size: null, modified: null });
            setMetaVersion(v => v + 1);
            setError(!stat ? 'File not found' : stat.denied ? 'Access denied' : 'Not a file');
            return;
          }
          cacheMeta(key, { status: 'ok', size: stat.size, modified: stat.modified });
          setMetaVersion(v => v + 1);
          entry = statToFsEntry(stat, item.path);
        }
        if (opts) onFileSelect(item.root, item.path, entry, opts);
        else onFileSelect(item.root, item.path, entry);
      } catch (error) {
        if (signal.aborted || session.aborted) return;
        if (isAccessDenied(error)) {
          reportUnavailable(item.root, item.path, true);
          cacheMeta(key, { status: 'denied', size: null, modified: null });
          setMetaVersion(v => v + 1);
          setError('Access denied');
        } else setError(api.friendlyMessage(error));
      } finally {
        if (!signal.aborted) target.current = null;
        selection.finish(signal);
      }
    },
    [agent.id, onFileSelect, selection, metaKey, reportUnavailable],
  );

  const removeItem = useCallback(
    async (item: CollectionItem) => {
      if (!selected) return;
      setBusy(true);
      setError(null);
      try {
        await api.patchCollection(agent.id, selected.name, {
          item_remove: { root: item.root, path: item.path },
        });
        onRefresh();
      } catch (e: any) {
        setError(api.friendlyMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [agent.id, onRefresh, selected],
  );

  const createCollection = async () => {
    const name = newName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      await api.createCollection(agent.id, name);
      setNewName('');
      setNewOpen(false);
      setSelectedName(name);
      onRefresh();
    } catch (e: any) {
      setError(api.friendlyMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const deleteSelected = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteCollection(agent.id, selected.name);
      onRefresh();
    } catch (e: any) {
      setError(api.friendlyMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenInFilesRow = useCallback(
    (row: FileEntryListRowModel) => {
      const item = row.data as CollectionItem;
      const dir = item.path.replace(/\/[^/]+$/, '') || '/';
      onOpenInFiles(item.root, dir);
    },
    [onOpenInFiles],
  );

  const handleRemoveRow = useCallback(
    (row: FileEntryListRowModel) => {
      removeItem(row.data as CollectionItem);
    },
    [removeItem],
  );

  const renderNameHoverActions = useCallback(
    (row: FileEntryListRowModel) => (
      <>
        <button
          type="button"
          title="Open in Files"
          style={fileListStyles.copyNameBtn}
          onClick={(e) => {
            e.stopPropagation();
            handleOpenInFilesRow(row);
          }}
        >
          <svg style={{ display: 'block' }} width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M2 4.5C2 3.67 2.67 3 3.5 3H6.29a1 1 0 0 1 .7.29L8 4.5h4.5c.83 0 1.5.67 1.5 1.5v5.5c0 .83-.67 1.5-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" fill="currentColor"/>
          </svg>
        </button>
        <button
          type="button"
          title="Remove from collection"
          style={fileListStyles.copyNameBtn}
          onClick={(e) => {
            e.stopPropagation();
            handleRemoveRow(row);
          }}
        >
          ×
        </button>
      </>
    ),
    [handleOpenInFilesRow, handleRemoveRow],
  );

  const getRowMenuActions = useCallback(
    (
      row: FileEntryListRowModel,
      ctx: { copyPath: () => void; copied: boolean; close: () => void },
    ): FileRowMenuAction[] => [
      ...(!row.entry.denied && !row.unavailable
        ? previewRowActions(canOpenOther).map(action => ({
          ...action,
          onSelect: () => {
            ctx.close();
            void openItem(row.data as CollectionItem, { mode: action.id });
          },
        }))
        : []),
      {
        kind: 'button',
        id: 'open-in-files',
        label: 'Open in Files',
        icon: <IconFolder style={{ width: 15, height: 15 }} />,
        onSelect: () => {
          ctx.close();
          handleOpenInFilesRow(row);
        },
      },
      {
        kind: 'button',
        id: 'copy-path',
        label: ctx.copied ? 'Copied full path' : 'Copy full path',
        icon: ctx.copied
          ? <IconCheck style={{ width: 15, height: 15 }} />
          : <IconClipboard style={{ width: 15, height: 15 }} />,
        success: ctx.copied,
        onSelect: ctx.copyPath,
      },
      {
        kind: 'button',
        id: 'remove',
        label: 'Remove from collection',
        icon: <IconTrash style={{ width: 15, height: 15 }} />,
        danger: true,
        disabled: busy,
        onSelect: () => {
          ctx.close();
          handleRemoveRow(row);
        },
      },
    ],
    [busy, handleOpenInFilesRow, handleRemoveRow, canOpenOther, openItem],
  );

  // The workspace owns the only document shortcut listener. The collection
  // supplies its sorted candidates and keeps its async access checks.
  useLayoutEffect(() => {
    if (!onCollectionBrowse || isMobile || !active || !activeTab || activeTab.agentId !== agent.id) return;
    onCollectionBrowse(step => {
      const files = listRows.filter(r => !r.entry.denied && !r.unavailable);
      const index = files.findIndex(r => {
        const item = r.data as CollectionItem;
        return item.root === activeTab.root && item.path === activeTab.path;
      });
      if (index < 0 || !files[index + step]) return false;
      void openItem(files[index + step].data as CollectionItem, { mode: 'browse' });
      return true;
    });
    return () => onCollectionBrowse(null);
  }, [onCollectionBrowse, isMobile, active, activeTab, agent.id, listRows, openItem]);

  const actionStyle = isMobile ? { ...styles.btn, ...styles.mobileAction } : styles.btn;
  const nameField = { flex: 1, background: c.bgSubtle, height: toolbarHeight };

  if (collections.length === 0) {
    return (
      <div style={styles.emptyWrap}>
        <p style={styles.emptyTitle}>No collections</p>
        <p style={styles.emptyHint}>Group files across roots.</p>
        {error && <p style={styles.errorText}>{error}</p>}
        {newOpen ? (
          <div style={isMobile ? { ...styles.newRow, width: '100%', maxWidth: 320 } : styles.newRow}>
            <TextInput compact={isMobile}
              frameStyle={nameField}
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') createCollection();
                if (e.key === 'Escape') setNewOpen(false);
              }}
              placeholder="Collection name"
              style={styles.input}
            />
            <button type="button" disabled={busy} onClick={createCollection} style={actionStyle}>
              Create
            </button>
          </div>
        ) : (
          <button type="button" disabled={busy} onClick={() => setNewOpen(true)} style={styles.btnPrimary}>
            New collection
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={styles.wrap}>
      <div style={isMobile && newOpen ? { ...styles.toolbar, padding: '8px 10px 6px', borderBottom: 0 } : styles.toolbar}>
        <CompactSelect
          compact={isMobile}
          aria-label="Collection"
          frameStyle={{ flex: '1 1 110px' }}
          value={selectedName ?? ''}
          onChange={(e) => setSelectedName(e.target.value)}
          style={isMobile ? { height: toolbarHeight, background: c.bgSubtle } : styles.select}
        >
          {collections.map((c: CollectionInfo) => (
            <option key={c.name} value={c.name}>{c.name}</option>
          ))}
        </CompactSelect>
        <button type="button" disabled={busy} aria-expanded={newOpen} onClick={() => setNewOpen((v) => !v)} style={actionStyle}>
          + New
        </button>
        <button type="button" disabled={busy || !selected} onClick={deleteSelected}
          style={isMobile ? { ...styles.btnDanger, ...styles.mobileAction } : styles.btnDanger}>
          Delete
        </button>
        {agent.pending_collections_update && (
          <span style={styles.pendingBadge}>Pending sync</span>
        )}
      </div>
      {newOpen && (
        <div style={isMobile ? { ...styles.newBar, padding: '0 10px 8px' } : styles.newBar}>
          <TextInput compact={isMobile}
            frameStyle={nameField}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && createCollection()}
            placeholder="New collection name"
            style={styles.input}
          />
          <button type="button" disabled={busy} onClick={createCollection} style={actionStyle}>
            Create
          </button>
        </div>
      )}
      {error && <div style={styles.errorBar}>{error}</div>}

      <div style={styles.listWrap}>
        <FileEntryList
          rows={listRows}
          sortBy={sortBy}
          sortAsc={sortAsc}
          onToggleSort={toggleSort}
          showRootColumn
          emptyMessage="Empty — add from Files."
          dragScope={dragScope}
          onRowClick={(row, _, keep, side) => void openItem(row.data as CollectionItem,
            side ? { mode: 'drop', side } : keep ? { mode: 'keep' } : undefined)}
          renderNameHoverActions={renderNameHoverActions}
          getRowMenuActions={getRowMenuActions}
          allowHoverActionsWhenBlocked
        />
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, flex: 1, minWidth: 0 },
  listWrap: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' },
  toolbar: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, padding: '8px 10px',
    borderBottom: `1px solid ${c.border}`, flexShrink: 0, minWidth: 0,
  },
  select: {
    fontSize: 13, padding: '4px 8px', borderRadius: radius.sm,
    border: `1px solid ${c.border}`, background: c.bgSubtle, color: c.text,
    fontFamily: font.sans, flex: '1 1 110px', minWidth: 0, maxWidth: 220,
  },
  btn: {
    padding: '4px 10px', borderRadius: radius.sm, border: `1px solid ${c.border}`,
    background: c.bgSubtle, color: c.text, cursor: 'pointer', fontSize: 12,
    fontFamily: font.sans, whiteSpace: 'nowrap', flexShrink: 0,
  },
  mobileAction: {
    height: toolbarHeight, minWidth: 60, padding: '0 8px',
  },
  btnPrimary: {
    padding: '6px 14px', borderRadius: radius.sm, border: 'none',
    background: c.accent, color: c.onAccent, cursor: 'pointer', fontSize: 13,
    fontFamily: font.sans, fontWeight: 600, marginTop: 28,
  },
  btnDanger: {
    padding: '4px 10px', borderRadius: radius.sm, border: `1px solid ${c.border}`,
    background: 'transparent', color: c.danger, cursor: 'pointer', fontSize: 12,
    fontFamily: font.sans, whiteSpace: 'nowrap', flexShrink: 0,
  },
  pendingBadge: {
    fontSize: 11, color: c.warning, background: c.warningBg,
    padding: '2px 8px', borderRadius: radius.pill, whiteSpace: 'nowrap', flexShrink: 0,
  },
  newBar: {
    display: 'flex', gap: 6, padding: '6px 10px', borderBottom: `1px solid ${c.border}`, minWidth: 0,
  },
  newRow: { display: 'flex', gap: 8, marginTop: 28 },
  input: {
    flex: 1, minWidth: 0, fontSize: 13, padding: '6px 8px', borderRadius: radius.sm,
    border: `1px solid ${c.border}`, background: c.bgSubtle, color: c.text,
    fontFamily: font.sans,
  },
  errorBar: { fontSize: 12, color: c.danger, padding: '6px 12px' },
  errorText: { fontSize: 12, color: c.danger, marginTop: 12 },
  emptyWrap: {
    flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', padding: 24, textAlign: 'center',
  },
  emptyTitle: { fontSize: 15, fontWeight: 600, color: c.text, margin: 0 },
  emptyHint: { fontSize: 13, color: c.textMuted, marginTop: 8, maxWidth: 360 },
};
