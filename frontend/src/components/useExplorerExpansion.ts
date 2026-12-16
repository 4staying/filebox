import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RootInfo } from '../api/client';
import {
  buildExplorerIndex, directoryChain, type ExplorerSortKey, isSameOrDescendant, MAX_CACHED_DIRECTORIES, MAX_CACHED_ENTRIES,
  nodeKey, parentPath, planFolds, splitNodeKey, type ExplorerIndex,
} from './explorerTree';
import { PAGE_LIMIT, useExplorerLoader, type ShowNotice } from './useExplorerLoader';

export type VisibleRange = { rows: ExplorerIndex; start: number; end: number };

export function useExplorerExpansion(
  agentId: string, roots: RootInfo[], active: boolean, showNotice: ShowNotice,
  sortBy: ExplorerSortKey, sortAsc: boolean,
) {
  const [expanded, setExpanded] = useState(new Set<string>());
  const open = useRef(expanded);
  const visible = useRef<VisibleRange | null>(null);
  const { nodes, controls } = useExplorerLoader(agentId, open, showNotice);

  const rows = useMemo(
    () => buildExplorerIndex(roots, expanded, nodes, sortBy, sortAsc),
    [roots, expanded, nodes, sortBy, sortAsc],
  );

  const commit = useCallback((next: Set<string>) => {
    open.current = next;
    setExpanded(next);
  }, []);

  const actions = useMemo(() => {
    function retain(keep: Set<string>) {
      const close = new Set<string>();
      for (const key of controls.listings.current.keys()) {
        if (!keep.has(key)) close.add(key);
      }
      commit(keep);
      controls.cancel(close);
      controls.trim(keep, MAX_CACHED_ENTRIES);
    }

    function collapse(root: string, path: string) {
      const close = new Set<string>();
      const next = new Set(open.current);
      for (const key of controls.listings.current.keys()) {
        if (isSameOrDescendant(key, root, path)) {
          close.add(key);
          next.delete(key);
        }
      }
      commit(next);
      controls.cancel(close);
    }

    function visibleKeys() {
      const keys = new Set<string>();
      const view = visible.current;
      if (view) {
        for (let i = view.start; i < view.end; i++) {
          const row = view.rows.at(i);
          if (!row) break;
          keys.add(row.id);
          keys.add(nodeKey(row.root, row.kind === 'node' ? parentPath(row.path) : row.parentPath));
        }
      }
      return keys;
    }

    function request(key: string, mode: 'expand' | 'resume' | 'append', locating = false) {
      const state = controls.listings.current.get(key);
      const append = mode === 'append';
      if (mode === 'expand' && open.current.has(key)) return true;
      if (mode !== 'expand' && !open.current.has(key)) return false;
      if (append && (!state?.nextCursor || state.loading)) return false;
      const next = new Set(open.current).add(key);
      const load = append || (!state?.loaded && !state?.loading);
      const reserve = load ? PAGE_LIMIT : 0;
      const limit = MAX_CACHED_ENTRIES - reserve - controls.reserved();
      const folds = planFolds(next, controls.listings.current, key, visibleKeys(), limit);
      if (!folds) {
        showNotice(next.size > MAX_CACHED_DIRECTORIES
          ? 'This path is too deep for the tree. Continue in Files.'
          : 'This path fills the Explorer cache. Continue in Files or collapse another folder.');
        return false;
      }
      if (folds.length) {
        for (const id of folds) next.delete(id);
        controls.cancel(new Set(folds));
      }
      if (mode === 'expand' || folds.length) commit(next);
      controls.trim(next, limit);
      if (load) controls.load(key, append, PAGE_LIMIT, locating);
      else controls.touch(key);
      return true;
    }

    function cancel(root: string, path: string) {
      const key = nodeKey(root, path);
      const state = controls.listings.current.get(key);
      if (!state?.loaded) {
        // No listing exists to fall back to. Leave a working expand button.
        collapse(root, path);
      } else {
        const keys = new Set<string>();
        for (const id of controls.listings.current.keys()) {
          if (isSameOrDescendant(id, root, path)) keys.add(id);
        }
        controls.cancel(keys);
        const next = new Set(open.current);
        for (const id of keys) {
          if (!controls.listings.current.get(id)?.loaded) next.delete(id);
        }
        commit(next);
      }
      showNotice('Folder loading cancelled.', 2_500);
    }

    function refresh(root: string, path: string) {
      const targets = [nodeKey(root, path)];
      if (path !== '/') targets.push(nodeKey(root, parentPath(path)));
      controls.refresh(targets);
    }

    return {
      expand: (root: string, path: string, locating = false) => request(nodeKey(root, path), 'expand', locating),
      locateNext: (key: string) => request(key, 'append', true),
      append: (root: string, path: string) => request(nodeKey(root, path), 'append'),
      resume: (key: string) => request(key, 'resume'),
      retry: (root: string, path: string, append: boolean) => {
        if (append) request(nodeKey(root, path), 'append');
        else controls.refresh([nodeKey(root, path)]);
      },
      refresh, collapse, cancel, cancelRefresh: controls.cancelRefresh, touch: controls.touch,
      collapseAll: () => retain(new Set()),
      collapseOthers: (root: string, path: string) => {
        retain(new Set(directoryChain(path).map(part => nodeKey(root, part))));
      },
    };
  }, [commit, controls, showNotice]);

  const previousRoots = useRef(roots);
  useLayoutEffect(() => {
    const previous = new Map(previousRoots.current.map(root => [root.name, root.path_display]));
    previousRoots.current = roots;
    const enabled = new Set(roots.filter(root =>
      !previous.has(root.name) || previous.get(root.name) === root.path_display
    ).map(root => root.name));
    const stale = new Set<string>();
    for (const key of controls.listings.current.keys()) {
      if (!enabled.has(splitNodeKey(key).root)) stale.add(key);
    }
    // A refreshed parent can lose an open child or replace it with a file.
    // Keep only branches that were reachable in this committed index.
    for (const key of expanded) {
      const row = rows.find(key)?.row;
      if (!row?.expanded || row.denied) stale.add(key);
    }
    if (!stale.size) return;
    controls.drop(stale);
    commit(new Set([...open.current].filter(key => !stale.has(key))));
  }, [commit, controls, expanded, roots, rows]);

  useEffect(() => {
    if (!active) {
      controls.cancel(new Set(controls.listings.current.keys()));
      return;
    }
    for (const key of open.current) {
      const state = controls.listings.current.get(key);
      if (!state?.loaded && !state?.loading) actions.resume(key);
    }
  }, [actions, active, controls]);

  return { expanded, nodes, rows, visible, actions };
}

export type ExpansionActions = ReturnType<typeof useExplorerExpansion>['actions'];
