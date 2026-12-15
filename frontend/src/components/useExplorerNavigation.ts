import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { FixedSizeList } from 'react-window';
import {
  directoryChain, isSameOrDescendant, nodeKey, splitNodeKey,
  type DirectoryState, type ExplorerIndex,
} from './explorerTree';
import type { ExpansionActions } from './useExplorerExpansion';
import type { ShowNotice } from './useExplorerLoader';

interface Options {
  currentKey: string | null;
  nonce: number | null;
  ready: boolean;
  rows: ExplorerIndex;
  nodes: Map<string, DirectoryState>;
  actions: ExpansionActions;
  listRef: RefObject<FixedSizeList | null>;
  select: (key: string) => void;
  onNavigateDir: (root: string, path: string) => void;
  showNotice: ShowNotice;
}

interface Destination {
  key: string | null;
  nonce: number | null;
  pending: boolean;
  locate: boolean;
  echo: string | null;
  blocked?: string;
}

export function useExplorerNavigation({
  currentKey, nonce, ready, rows, nodes, actions, listRef, select, onNavigateDir, showNotice,
}: Options) {
  const destination = useRef<Destination>({
    key: null, nonce: null, pending: false, locate: false, echo: null,
  });
  const finding = currentKey && [...nodes].find(([key, state]) => {
    if (!state.locating) return false;
    const parent = splitNodeKey(key);
    return isSameOrDescendant(currentKey, parent.root, parent.path);
  })?.[0];

  const stop = useCallback(() => {
    destination.current = { key: currentKey, nonce, pending: false, locate: false, echo: null };
  }, [currentKey, nonce]);

  const navigateHere = useCallback((root: string, path: string) => {
    stop();
    const id = nodeKey(root, path);
    // App may commit the controlled location after the local selection.
    // Consume its echo once without replacing a selected file with its parent.
    destination.current.echo = id === currentKey ? null : id;
    actions.touch(id);
    onNavigateDir(root, path);
  }, [actions, currentKey, onNavigateDir, stop]);

  const cancel = useCallback((root: string, path: string) => {
    const target = destination.current.key;
    if (target && isSameOrDescendant(target, root, path)) stop();
    actions.cancel(root, path);
  }, [actions, stop]);

  useEffect(() => {
    const dest = destination.current;
    const locate = nonce !== null && dest.nonce !== nonce;
    // Observe real changes even while hidden. A → B → A in Files is a new
    // destination, whereas hiding and showing A should preserve a manual fold.
    if (dest.key !== currentKey || locate) {
      dest.key = currentKey;
      dest.nonce = nonce;
      dest.pending = !!currentKey && (locate || dest.echo !== currentKey);
      dest.locate = locate;
      dest.blocked = undefined;
      dest.echo = null;
    }
    if (!ready || !currentKey || !dest.pending) return;

    const { root, path } = splitNodeKey(currentKey);
    let nearest = rows.find(nodeKey(root, '/'));
    // Advance only over committed, readable directory rows. Each listing
    // (including an appended page) wakes this effect for the next step.
    if (nearest) {
      for (const part of directoryChain(path)) {
        const key = nodeKey(root, part);
        const match = rows.find(key);
        if (!match) {
          const parent = nearest.row;
          const state = nodes.get(parent.id);
          if (state?.error) {
            // An automatic page may have failed far below the viewport.
            // Reveal its retry row once without fighting subsequent scrolling.
            const index = rows.errorIndex(parent.id);
            if (index !== undefined && dest.blocked !== parent.id) {
              dest.blocked = parent.id;
              listRef.current?.scrollToItem(index, 'smart');
            }
            return;
          }
          dest.blocked = undefined;
          if (!state?.loaded || state.loading) return;
          // Agent pages are directory-first. Once the file section starts,
          // do not fetch thousands of unrelated files for a missing folder.
          if (state.nextCursor && state.items.at(-1)?.entry_type === 'directory') {
            if (!actions.locateNext(parent.id)) stop();
            return;
          }
          break;
        }
        if (!match.row.isDirectory || match.row.denied) break;
        nearest = match;
        if (!match.row.expanded) {
          if (!actions.expand(root, part, key !== currentKey)) stop();
          return;
        }
      }
    }
    dest.pending = false;
    if (nearest) {
      select(nearest.row.id);
      listRef.current?.scrollToItem(nearest.index, 'smart');
    }
    if (dest.locate) {
      showNotice(nearest?.row.id === currentKey
        ? 'Located the folder.' : 'Located the nearest available folder.', 2_500);
    }
  }, [actions, currentKey, listRef, nodes, nonce, ready, rows, select, showNotice, stop]);

  return { navigateHere, stop, cancel, finding };
}
