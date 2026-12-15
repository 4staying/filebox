import type { FsEntry, RootInfo } from '../api/client';

export interface DirectoryState {
  items: FsEntry[];
  nextCursor: string | null;
  loading: boolean;
  loadPhase: 'queued' | 'loading' | 'slow' | null;
  loadMode: 'replace' | 'append' | null;
  loaded: boolean;
  error: string | null;
  errorRetryable: boolean;
  errorAppend: boolean;
  lastUsed: number;
  locating?: boolean;
  refreshing?: boolean;
  progress?: { loaded: number; limit: number };
}

export type ExplorerSortKey = 'name' | 'modified';

export const MAX_CACHED_DIRECTORIES = 64;
export const MAX_CACHED_ENTRIES = 20_000;
const FILE_NAME_COLLATOR = new Intl.Collator(undefined, {
  sensitivity: 'base',
  numeric: true,
});
const SORTED_ENTRIES_CACHE = new WeakMap<
  FsEntry[],
  Map<string, FsEntry[]>
>();
const APPENDED_ENTRIES = new WeakMap<
  FsEntry[],
  { previous: FsEntry[]; appended: FsEntry[] }
>();
const MODIFIED_TIME_CACHE = new WeakMap<FsEntry, number>();

export function nodeKey(root: string, path: string): string {
  return `${root}\u0000${path}`;
}

export function splitNodeKey(key: string): { root: string; path: string } {
  const split = key.indexOf('\u0000');
  return { root: key.slice(0, split), path: key.slice(split + 1) };
}

export function childPath(parent: string, name: string): string {
  return parent === '/' ? `/${name}` : `${parent}/${name}`;
}

export function parentPath(path: string): string {
  if (path === '/') return '/';
  const parts = path.split('/').filter(Boolean);
  parts.pop();
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

export function displayPath(rootPath: string, relativePath: string): string {
  const base = rootPath.replace(/\/+$/, '');
  return relativePath === '/' ? base || '/' : `${base}${relativePath}`;
}

export function normalizePinPath(path: string): string {
  let normalized = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  return normalized || '/';
}

export function compareExplorerEntries(
  a: FsEntry,
  b: FsEntry,
  sortBy: ExplorerSortKey,
  sortAsc: boolean,
): number {
  const aDirectory = a.entry_type === 'directory';
  const bDirectory = b.entry_type === 'directory';
  if (aDirectory !== bDirectory) return aDirectory ? -1 : 1;

  let comparison = 0;
  if (sortBy === 'modified') {
    const aTime = modifiedTime(a);
    const bTime = modifiedTime(b);
    const aHasTime = Number.isFinite(aTime);
    const bHasTime = Number.isFinite(bTime);
    if (aHasTime !== bHasTime) return aHasTime ? -1 : 1;
    if (aHasTime && bHasTime) comparison = aTime - bTime;
  } else {
    comparison = FILE_NAME_COLLATOR.compare(a.name, b.name);
  }

  if (comparison !== 0) return sortAsc ? comparison : -comparison;
  return FILE_NAME_COLLATOR.compare(a.name, b.name);
}

function modifiedTime(entry: FsEntry): number {
  const cached = MODIFIED_TIME_CACHE.get(entry);
  if (cached !== undefined) return cached;
  const parsed = entry.modified ? Date.parse(entry.modified) : Number.NaN;
  MODIFIED_TIME_CACHE.set(entry, parsed);
  return parsed;
}

export function mergeSortedEntries(
  left: FsEntry[],
  right: FsEntry[],
  sortBy: ExplorerSortKey,
  sortAsc: boolean,
): FsEntry[] {
  const merged: FsEntry[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (
      compareExplorerEntries(
        left[leftIndex],
        right[rightIndex],
        sortBy,
        sortAsc,
      ) <= 0
    ) {
      merged.push(left[leftIndex]);
      leftIndex += 1;
    } else {
      merged.push(right[rightIndex]);
      rightIndex += 1;
    }
  }
  if (leftIndex < left.length) merged.push(...left.slice(leftIndex));
  if (rightIndex < right.length) merged.push(...right.slice(rightIndex));
  return merged;
}

export function sortedExplorerEntries(
  items: FsEntry[],
  sortBy: ExplorerSortKey,
  sortAsc: boolean,
): FsEntry[] {
  const cacheKey = `${sortBy}:${sortAsc ? 'asc' : 'desc'}`;
  const cached = SORTED_ENTRIES_CACHE.get(items)?.get(cacheKey);
  if (cached) return cached;

  const append = APPENDED_ENTRIES.get(items);
  const sorted = append
    ? mergeSortedEntries(
        sortedExplorerEntries(append.previous, sortBy, sortAsc),
        sortedExplorerEntries(append.appended, sortBy, sortAsc),
        sortBy,
        sortAsc,
      )
    : [...items].sort(
        (a, b) => compareExplorerEntries(a, b, sortBy, sortAsc),
      );
  if (append) APPENDED_ENTRIES.delete(items);
  const itemCache = SORTED_ENTRIES_CACHE.get(items) ?? new Map<string, FsEntry[]>();
  itemCache.set(cacheKey, sorted);
  SORTED_ENTRIES_CACHE.set(items, itemCache);
  return sorted;
}

export function appendExplorerEntries(existing: FsEntry[], appended: FsEntry[]): FsEntry[] {
  const combined = [...existing, ...appended];
  APPENDED_ENTRIES.set(combined, { previous: existing, appended });
  return combined;
}

export function isSameOrDescendant(
  candidateKey: string,
  root: string,
  path: string,
): boolean {
  const candidate = splitNodeKey(candidateKey);
  if (candidate.root !== root) return false;
  if (candidate.path === path) return true;
  return path === '/'
    ? candidate.path.startsWith('/')
    : candidate.path.startsWith(`${path}/`);
}

export function totalCachedEntries(nodes: Map<string, DirectoryState>): number {
  let total = 0;
  nodes.forEach((state) => {
    total += state.items.length;
  });
  return total;
}

export function trimCollapsedCache(
  nodes: Map<string, DirectoryState>,
  expanded: Set<string>,
  entryLimit = MAX_CACHED_ENTRIES,
): Map<string, DirectoryState> {
  let totalEntries = totalCachedEntries(nodes);
  while (
    nodes.size > MAX_CACHED_DIRECTORIES
    || totalEntries > entryLimit
  ) {
    let candidate: { key: string; state: DirectoryState } | null = null;
    nodes.forEach((state, key) => {
      if (expanded.has(key) || state.loading) return;
      if (!candidate || state.lastUsed < candidate.state.lastUsed) {
        candidate = { key, state };
      }
    });
    if (!candidate) break;
    const evicted = candidate as { key: string; state: DirectoryState };
    nodes.delete(evicted.key);
    totalEntries -= evicted.state.items.length;
  }
  return nodes;
}

export function directoryChain(path: string): string[] {
  const chain = ['/'];
  for (const part of path.split('/')) {
    if (part) chain.push(childPath(chain[chain.length - 1], part));
  }
  return chain;
}

/** Include the requested expansion in the input. Remove only leaves, so a
 * single new folder never closes a whole working subtree. A deep reveal can
 * reclaim several slots, but never any of its own ancestors. */
export function planFolds(
  expanded: Set<string>,
  nodes: Map<string, DirectoryState>,
  target: string,
  visible: Set<string>,
  entryLimit: number,
): string[] | null {
  const remaining = new Set(expanded);
  const folds: string[] = [];
  let count = 0;
  for (const [key, state] of nodes) {
    if (remaining.has(key) || state.loading || key === target) count += state.items.length;
  }
  while (remaining.size > MAX_CACHED_DIRECTORIES || count > entryLimit) {
    const parents = new Set<string>();
    for (const key of remaining) {
      const { root, path } = splitNodeKey(key);
      if (path !== '/') parents.add(nodeKey(root, parentPath(path)));
    }
    let oldest: string | undefined;
    let bestRank = Infinity;
    let bestTime = Infinity;
    for (const key of remaining) {
      if (parents.has(key)) continue;
      const { root, path } = splitNodeKey(key);
      if (isSameOrDescendant(target, root, path)) continue;
      const state = nodes.get(key);
      // Folding an empty folder only helps with the directory count.
      const empty = count > entryLimit && !state?.items.length;
      const rank = (empty ? 4 : 0) + (visible.has(key) ? 2 : 0) + (state?.loading ? 1 : 0);
      const time = state?.lastUsed ?? 0;
      if (rank < bestRank || (rank === bestRank && time < bestTime)) {
        oldest = key;
        bestRank = rank;
        bestTime = time;
      }
    }
    if (oldest === undefined) return null;
    remaining.delete(oldest);
    count -= nodes.get(oldest)?.items.length ?? 0;
    folds.push(oldest);
  }
  return folds;
}

export type ExplorerRow =
  | {
      kind: 'node';
      id: string;
      root: string;
      path: string;
      fullPath: string;
      label: string;
      depth: number;
      isRoot: boolean;
      isDirectory: boolean;
      denied: boolean;
      expanded: boolean;
      loading: boolean;
      entry?: FsEntry;
    }
  | {
      kind: 'message';
      id: string;
      root: string;
      parentPath: string;
      depth: number;
      message: string;
      retryable: boolean;
      append: boolean;
    }
  | {
      kind: 'loading';
      id: string;
      root: string;
      parentPath: string;
      depth: number;
      message: string;
    }
  | {
      kind: 'load-more';
      id: string;
      root: string;
      parentPath: string;
      depth: number;
      loading: boolean;
    };

export const EMPTY_DIRECTORY: DirectoryState = {
  items: [],
  nextCursor: null,
  loading: false,
  loadPhase: null,
  loadMode: null,
  loaded: false,
  error: null,
  errorRetryable: false,
  errorAppend: false,
  lastUsed: 0,
};

type NodeRow = Extract<ExplorerRow, { kind: 'node' }>;
type Match = { index: number; row: NodeRow };
export interface ExplorerIndex {
  length: number;
  at(index: number): ExplorerRow | undefined;
  find(id: string | null): Match | undefined;
  errorIndex(key: string): number | undefined;
  adjacent(index: number | undefined, delta: -1 | 1): Match | undefined;
}

// Reuse the same offsets across expansion, selection and loading state changes.
// A new page or sort order produces a different immutable array.
const positions = new WeakMap<FsEntry[], Map<string, number>>();
function indexNames(items: FsEntry[]) {
  let offsets = positions.get(items);
  if (!offsets) {
    offsets = new Map();
    for (let i = 0; i < items.length; i++) offsets.set(items[i].name, i);
    positions.set(items, offsets);
  }
  return offsets;
}

/** Each expanded branch splits its parent's listing into contiguous runs.
 * Rebuilding the tree visits open folders, not every file. The virtual list
 * resolves a row by binary search and materializes only the requested entry. */
export function buildExplorerIndex(
  roots: RootInfo[],
  expanded: Set<string>,
  nodes: Map<string, DirectoryState>,
  sortBy: ExplorerSortKey,
  sortAsc: boolean,
): ExplorerIndex {
  const runs: { start: number; read: (offset: number) => ExplorerRow }[] = [];
  const errors = new Map<string, number>();
  const rootIndices = new Map<string, number>();
  const children = new Map<string, string[]>();
  const lookups = new Map<string, (name: string) => number | undefined>();
  let length = 0;
  for (const id of expanded) {
    const { root, path } = splitNodeKey(id);
    if (path === '/') continue;
    const parent = nodeKey(root, parentPath(path));
    const names = children.get(parent) ?? [];
    names.push(path.slice(path.lastIndexOf('/') + 1));
    children.set(parent, names);
  }
  function single(row: ExplorerRow) {
    runs.push({ start: length++, read: () => row });
  }
  function visit(info: RootInfo, path: string, depth: number) {
    const root = info.name;
    const key = nodeKey(root, path);
    const state = nodes.get(key) ?? EMPTY_DIRECTORY;
    const context = { root, parentPath: path, depth };
    if (state.loading && state.loadMode === 'replace') {
      single({
        ...context, kind: 'loading', id: `loading:${key}`,
        message: state.progress ? `Refreshing… ${state.progress.loaded} / ${state.progress.limit}`
          : state.loadPhase === 'queued' ? 'Waiting to load…'
          : state.loadPhase === 'slow' ? 'Still loading this folder…' : 'Loading folder…',
      });
    }
    const items = sortedExplorerEntries(state.items, sortBy, sortAsc);
    const offsets = indexNames(items);
    const ranges: { from: number; end: number; start: number }[] = [];
    let from = 0;
    function append(end: number) {
      if (from >= end) return;
      const range = { from, end, start: length };
      ranges.push(range);
      runs.push({
        start: length,
        read(offset) {
          const entry = items[range.from + offset];
          const relative = childPath(path, entry.name);
          const id = nodeKey(root, relative);
          const isDirectory = entry.entry_type === 'directory';
          return {
            kind: 'node', id, root, path: relative, depth, entry, isDirectory,
            fullPath: displayPath(info.path_display, relative), label: entry.name,
            isRoot: false, denied: entry.denied, expanded: isDirectory && expanded.has(id),
            loading: isDirectory && !!nodes.get(id)?.loading,
          };
        },
      });
      length += end - from;
      from = end;
    }
    const branches: number[] = [];
    for (const name of children.get(key) ?? []) {
      const i = offsets.get(name);
      if (i !== undefined && items[i].entry_type === 'directory' && !items[i].denied) branches.push(i);
    }
    for (const i of branches.sort((a, b) => a - b)) {
      append(i + 1);
      visit(info, childPath(path, items[i].name), depth + 1);
    }
    append(items.length);
    lookups.set(key, name => {
      const offset = offsets.get(name);
      if (offset === undefined) return;
      const range = ranges.find(r => r.end > offset);
      if (range) return range.start + offset - range.from;
    });
    if (state.error) {
      errors.set(key, length);
      single({
        ...context, kind: 'message', id: `error:${key}`, message: state.error,
        retryable: state.errorRetryable, append: state.errorAppend,
      });
    }
    if (state.nextCursor && !state.error && state.loadMode !== 'replace') {
      single({
        ...context, kind: 'load-more', id: `more:${key}:${state.nextCursor}`,
        loading: state.loading && state.loadMode === 'append',
      });
    }
  }
  for (const root of roots) {
    const id = nodeKey(root.name, '/');
    rootIndices.set(root.name, length);
    single({
      kind: 'node', id, root: root.name, path: '/', fullPath: root.path_display,
      label: root.name, depth: 0, isRoot: true, isDirectory: true, denied: false,
      expanded: expanded.has(id), loading: !!nodes.get(id)?.loading,
    });
    if (expanded.has(id)) visit(root, '/', 1);
  }
  function at(index: number) {
    if (index < 0 || index >= length) return;
    let low = 0;
    let high = runs.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (runs[mid].start <= index) low = mid;
      else high = mid;
    }
    return runs[low].read(index - runs[low].start);
  }
  return {
    length, at,
    errorIndex: key => errors.get(key),
    find(id) {
      if (!id) return;
      const { root, path } = splitNodeKey(id);
      const index = path === '/' ? rootIndices.get(root)
        : lookups.get(nodeKey(root, parentPath(path)))?.(path.slice(path.lastIndexOf('/') + 1));
      if (index === undefined) return;
      const row = at(index);
      if (row?.kind === 'node') return { row, index };
    },
    adjacent(index, delta) {
      for (let i = index === undefined ? 0 : index + delta; i >= 0 && i < length; i += delta) {
        const row = at(i);
        if (row?.kind === 'node') return { row, index: i };
      }
    },
  };
}
