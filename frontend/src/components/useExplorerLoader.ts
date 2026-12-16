import { listDirectory } from '../api/filesystem';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import * as api from '../api/client';
import { isRetryableError, retryAsync } from '../api/retry';
import {
  appendExplorerEntries, EMPTY_DIRECTORY, MAX_CACHED_DIRECTORIES, MAX_CACHED_ENTRIES, splitNodeKey,
  totalCachedEntries, trimCollapsedCache, type DirectoryState,
} from './explorerTree';

export type ShowNotice = (message: string | null, autoDismissMs?: number) => void;
export const PAGE_LIMIT = 200;
const MAX_CONCURRENT_LOADS = 2;
const SLOW_DIRECTORY_LOAD_MS = 8_000;
const DIRECTORY_LOAD_TIMEOUT_MS = 35_000;
const REFRESH_PAGE_LIMIT = 1_000;

class ListingChanged extends Error {
  constructor() {
    super('Folder contents changed during loading. Retry to refresh the folder.');
  }
}

interface LoadTask {
  key: string;
  append: boolean;
  limit: number;
  reserve: number;
  controller: AbortController;
  refresh?: Refresh;
}

interface Refresh {
  pending: number;
  failed: boolean;
  cancelled: boolean;
}

export function directoryErrorMessage(error: unknown): string {
  const friendly = api.friendlyMessage(error);
  if (friendly !== 'An unexpected error occurred.') return friendly;
  if (error instanceof Error && error.message) {
    if (/failed to fetch|load failed|networkerror|network request failed/i.test(error.message)) {
      return 'Network connection was interrupted. Check the connection and retry.';
    }
    return error.message;
  }
  if (typeof error === 'string' && error.trim()) return error;
  if (
    typeof error === 'object'
    && error !== null
    && 'message' in error
    && typeof error.message === 'string'
    && error.message.trim()
  ) {
    return error.message;
  }
  return 'Failed to load folder.';
}

// Re-read the already loaded prefix on refresh. Stage the replacement until
// complete so a slow page, error or cancellation cannot truncate the tree.
async function readListing(
  agentId: string, task: LoadTask, previous: DirectoryState,
  progress: (loaded: number) => void,
) {
  const { root, path } = splitNodeKey(task.key);
  const items: api.FsEntry[] = [];
  const seen = new Set<string>();
  const names = new Set<string>();
  let cursor = task.append ? previous.nextCursor : null;
  const { signal } = task.controller;
  do {
    if (cursor) seen.add(cursor);
    const limit = Math.min(task.limit - items.length, REFRESH_PAGE_LIMIT);
    const page = await retryAsync(
      (_, attemptSignal) => listDirectory(
        agentId, root, path, limit, cursor ?? undefined, false, attemptSignal,
      ),
      { maxAttempts: 3, agentId, signal, maxDurationMs: DIRECTORY_LOAD_TIMEOUT_MS },
    );
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    cursor = page.next_cursor ?? null;
    if (page.items.length > limit || (cursor && (seen.has(cursor) || !page.items.length))) {
      throw new ListingChanged();
    }
    // A vanished cursor can restart the Agent's scan at the first page.
    // Reject overlapping pages before creating duplicate row IDs.
    for (const entry of page.items) {
      if (names.has(entry.name)) throw new ListingChanged();
      names.add(entry.name);
    }
    if (task.append && previous.items.some(entry => names.has(entry.name))) throw new ListingChanged();
    items.push(...page.items);
    if (!cursor || !task.refresh || items.length >= task.limit) break;
    progress(items.length);
  } while (cursor);
  return {
    items: task.append ? appendExplorerEntries(previous.items, items) : items,
    nextCursor: cursor,
  };
}

export function useExplorerLoader(
  agentId: string, expanded: RefObject<Set<string>>, showNotice: ShowNotice,
) {
  const [nodes, setNodes] = useState(new Map<string, DirectoryState>());
  const current = useRef(nodes);
  const tick = useRef(0);
  // Pending owns both queued and running reservations. A cancelled request
  // releases its reservation immediately but occupies a slot until it unwinds.
  const pending = useRef(new Map<string, LoadTask>());
  const running = useRef(new Set<LoadTask>());

  const controls = useMemo(() => {
    function publish(next: Map<string, DirectoryState>) {
      current.current = next;
      setNodes(next);
    }

    function patch(key: string, changes: Partial<DirectoryState>) {
      const state = current.current.get(key) ?? EMPTY_DIRECTORY;
      publish(new Map(current.current).set(key, { ...state, ...changes }));
    }

    function reserved() {
      let count = 0;
      for (const task of pending.current.values()) count += task.reserve;
      return count;
    }

    function trim(keep: Set<string>, limit: number) {
      const next = trimCollapsedCache(new Map(current.current), keep, limit);
      if (next.size !== current.current.size) publish(next);
    }

    function finish(task: LoadTask, result: 'success' | 'failed' | 'cancelled') {
      pending.current.delete(task.key);
      const batch = task.refresh;
      if (current.current.size > MAX_CACHED_DIRECTORIES) trim(expanded.current, MAX_CACHED_ENTRIES);
      if (!batch) return;
      if (result === 'cancelled') batch.cancelled = true;
      if (result === 'failed') batch.failed = true;
      if (--batch.pending) return;
      if (batch.cancelled) showNotice('Refresh cancelled. Retry when ready.', 2_500);
      else if (batch.failed) showNotice('Refresh finished with errors. Retry the affected folder.', 4_000);
      else showNotice('Refresh complete.', 1_800);
    }

    async function run(task: LoadTask) {
      const { key } = task;
      const previous = current.current.get(key) ?? EMPTY_DIRECTORY;
      const ownsSlot = () => pending.current.get(key) === task;
      running.current.add(task);
      patch(key, { loadPhase: 'loading' });
      const slow = window.setTimeout(() => {
        if (ownsSlot()) patch(key, { loadPhase: 'slow' });
      }, SLOW_DIRECTORY_LOAD_MS);
      const idle = { loading: false, locating: false, refreshing: false, loadPhase: null, loadMode: null, progress: undefined };
      try {
        const listing = await readListing(agentId, task, previous, loaded => {
          if (ownsSlot()) patch(key, { progress: { loaded, limit: task.limit } });
        });
        if (!ownsSlot()) return;
        patch(key, { ...listing, ...idle, loaded: true, lastUsed: ++tick.current });
        finish(task, 'success');
      } catch (error) {
        if (!ownsSlot()) return;
        patch(key, {
          ...idle, loaded: true, error: directoryErrorMessage(error),
          errorRetryable: error instanceof ListingChanged || isRetryableError(error),
          errorAppend: task.append && !(error instanceof ListingChanged),
        });
        finish(task, 'failed');
      } finally {
        window.clearTimeout(slow);
        running.current.delete(task);
        pump();
      }
    }

    function pump() {
      for (const task of pending.current.values()) {
        if (running.current.size >= MAX_CONCURRENT_LOADS) break;
        if (![...running.current].some(active => active.key === task.key)) void run(task);
      }
    }

    function enqueue(key: string, append: boolean, limit: number, refresh?: Refresh, locating = false) {
      const previous = current.current.get(key) ?? EMPTY_DIRECTORY;
      const reserve = append ? limit : Math.max(0, limit - previous.items.length);
      pending.current.set(key, { key, append, limit, reserve, controller: new AbortController(), refresh });
      patch(key, {
        loading: true, locating, refreshing: !!refresh, loadPhase: 'queued', loadMode: append ? 'append' : 'replace',
        error: null, errorRetryable: false, errorAppend: false, lastUsed: ++tick.current,
      });
    }

    function load(key: string, append: boolean, limit: number, locating: boolean) {
      if (pending.current.has(key)) return;
      enqueue(key, append, limit, undefined, locating);
      if (current.current.size > MAX_CACHED_DIRECTORIES) trim(expanded.current, MAX_CACHED_ENTRIES);
      pump();
    }

    // Plan both requests together. Replacements reuse their own capacity.
    // Only a collapsed cache entry may be evicted by a refresh.
    function refresh(targets: string[]) {
      const keys = targets.filter(key => !pending.current.has(key));
      if (!keys.length) {
        showNotice('The selected branch is already refreshing.', 1_500);
        return;
      }
      if (keys.length + pending.current.size > MAX_CACHED_DIRECTORIES) {
        showNotice('The folder queue is full. Retry after a load finishes.', 2_500);
        return;
      }
      const keep = new Set([...expanded.current, ...targets]);
      const sizes = keys.map(key => current.current.get(key)?.items.length ?? 0);
      const extra = sizes.reduce((sum, size) => sum + Math.max(0, PAGE_LIMIT - size), 0);
      const budget = MAX_CACHED_ENTRIES - reserved();
      trim(keep, budget - extra);
      let free = budget - totalCachedEntries(current.current);
      if (free < sizes.filter(size => !size).length) {
        showNotice('No space to refresh this branch. Collapse another folder and retry.');
        return;
      }
      const batch = { pending: keys.length, cancelled: false, failed: false };
      // Leave at least one entry for any empty listing still to be refreshed.
      keys.forEach((key, i) => {
        const minimum = sizes.slice(i + 1).filter(size => !size).length;
        const growth = Math.min(free - minimum, Math.max(0, PAGE_LIMIT - sizes[i]));
        free -= growth;
        enqueue(key, false, sizes[i] + growth, batch);
      });
      showNotice(null);
      pump();
    }

    function cancel(keys: Set<string>) {
      for (const key of keys) {
        const task = pending.current.get(key);
        if (!task) continue;
        finish(task, 'cancelled');
        task.controller.abort();
        patch(key, { loading: false, locating: false, refreshing: false, loadPhase: null, loadMode: null, progress: undefined });
      }
      pump();
    }

    function cancelRefresh() {
      const keys = new Set<string>();
      for (const task of pending.current.values()) {
        if (task.refresh) keys.add(task.key);
      }
      cancel(keys);
    }

    function drop(keys: Set<string>) {
      cancel(keys);
      const next = new Map(current.current);
      for (const key of keys) next.delete(key);
      publish(next);
    }

    function touch(key: string) {
      const state = current.current.get(key);
      if (state && !state.loading) patch(key, { lastUsed: ++tick.current });
    }

    return { listings: current, reserved, trim, load, refresh, cancel, cancelRefresh, drop, touch };
  }, [agentId, expanded, showNotice]);

  useLayoutEffect(() => {
    const tasks = pending.current;
    return () => {
      for (const task of tasks.values()) task.controller.abort();
      tasks.clear();
    };
  }, []);

  return { nodes, controls };
}
