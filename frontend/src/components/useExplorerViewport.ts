import {
  useCallback, useLayoutEffect, useRef, useState, type RefObject,
} from 'react';
import type { FixedSizeList, ListOnScrollProps } from 'react-window';
import { nodeKey, parentPath, type ExplorerIndex } from './explorerTree';
import type { ExplorerLayout } from './ExplorerTrail';
import type { VisibleRange } from './useExplorerExpansion';

interface Snapshot extends VisibleRange {
  offset: number;
  selectedId: string | null;
  height: number;
  rowHeight: number;
}

// Choose a row that actually survives the change, not a removed descendant
// or a temporary spinner. Only inspect the previous viewport, never the tree.
function anchoredOffset(old: Snapshot, rows: ExplorerIndex, selectedId: string | null, rowHeight: number) {
  function anchor(index: number) {
    const row = old.rows.at(index);
    if (row?.kind !== 'node') return;
    const match = rows.find(row.id);
    if (match) return match.index * rowHeight - (index * old.rowHeight - old.offset);
  }
  for (const id of [selectedId, old.selectedId]) {
    const selected = old.rows.find(id);
    if (selected && selected.index >= old.start && selected.index < old.end) {
      const offset = anchor(selected.index);
      if (offset !== undefined) return offset;
    }
  }
  for (let i = old.start; i < old.end; i++) {
    const offset = anchor(i);
    if (offset !== undefined) return offset;
  }
  // The entire old viewport may have belonged to a folded subtree.
  const first = old.rows.at(old.start);
  if (first) {
    let path = first.kind === 'node' ? parentPath(first.path) : first.parentPath;
    while (true) {
      const parent = rows.find(nodeKey(first.root, path));
      if (parent) return parent.index * rowHeight;
      if (path === '/') break;
      path = parentPath(path);
    }
  }
  return old.offset;
}

export function useExplorerViewport(
  rows: ExplorerIndex, selectedId: string | null, rowHeight: number,
  visibleRef: RefObject<VisibleRange | null>,
  active = true,
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<FixedSizeList>(null);
  const snapshot = useRef<Snapshot | null>(null);
  const [height, setHeight] = useState(0);
  const [layout, setLayout] = useState<ExplorerLayout>('compact');
  const [trailId, setTrailId] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!active) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => {
      const width = viewport.clientWidth;
      setHeight(viewport.clientHeight);
      setLayout(width >= 680 ? 'wide' : width >= 460 ? 'medium' : width >= 300 ? 'compact' : 'tiny');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [active]);

  const track = useCallback((offset: number) => {
    if (!height) return;
    const start = Math.floor(offset / rowHeight);
    const end = Math.min(rows.length, Math.ceil((offset + height) / rowHeight));
    const view = { rows, start, end, offset, selectedId, rowHeight, height };
    snapshot.current = view;
    visibleRef.current = view;
    const first = Math.min(end - 1, Math.ceil(offset / rowHeight));
    const selected = rows.find(selectedId);
    const row = selected && selected.index >= first && selected.index < end
      ? selected.row : rows.at(first);
    if (!row) return setTrailId(null);
    const path = row.kind !== 'node' ? row.parentPath
      : row.expanded ? row.path : row.isRoot ? null : parentPath(row.path);
    setTrailId(path === null ? null : nodeKey(row.root, path));
  }, [height, rowHeight, rows, selectedId, visibleRef]);

  useLayoutEffect(() => {
    if (!height) return;
    const old = snapshot.current;
    let offset = old?.offset ?? 0;
    if (old && (old.rows !== rows || old.rowHeight !== rowHeight)) {
      offset = anchoredOffset(old, rows, selectedId, rowHeight);
    }
    offset = Math.max(0, Math.min(offset, rows.length * rowHeight - height));
    if (old && (offset !== old.offset || old.height !== height)) listRef.current?.scrollTo(offset);
    track(offset);
  }, [height, rows, rowHeight, selectedId, track]);

  const onScroll = useCallback(({ scrollOffset, scrollUpdateWasRequested }: ListOnScrollProps) => {
    // A child lifecycle callback may run before the parent's layout effect.
    // User-requested jumps win over anchoring. A native scroll caused by
    // shrinking the list must not overwrite the previous snapshot.
    if (scrollUpdateWasRequested || snapshot.current?.rows === rows) track(scrollOffset);
  }, [rows, track]);

  return { listRef, viewportRef, height, layout, trailId, onScroll };
}
