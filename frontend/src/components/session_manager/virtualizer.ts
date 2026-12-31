// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); React windowing virtualizer replacing @tanstack/react-virtual.
// Filebox custom module replacing a cc-switch-only dependency (no Tauri/Radix/TanStack/lucide).
// <FILEBOX_SPECIFIC_CODE>
import { useLayoutEffect, useReducer, useRef } from "react";

export interface Range {
  startIndex: number;
  endIndex: number;
  overscan: number;
  count: number;
}

export interface VirtualItem {
  key: string | number;
  index: number;
  start: number;
  end: number;
  size: number;
  lane: number;
}

export function defaultRangeExtractor(range: Range): number[] {
  const start = Math.max(0, range.startIndex - range.overscan);
  const end = Math.min(range.count - 1, range.endIndex + range.overscan);
  const out: number[] = [];
  for (let i = start; i <= end; i++) out.push(i);
  return out;
}

interface RectInstance {
  scrollElement: HTMLElement | null;
}

export function observeElementRect(
  instance: RectInstance,
  cb: (rect: { width: number; height: number }) => void
): () => void {
  const el = instance.scrollElement;
  if (!el) return () => undefined;
  const emit = () => {
    const r = el.getBoundingClientRect();
    cb({ width: r.width, height: r.height });
  };
  emit();
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(emit);
    ro.observe(el);
    return () => ro.disconnect();
  }
  window.addEventListener("resize", emit);
  return () => window.removeEventListener("resize", emit);
}

interface VirtualizerOptions {
  /** Immutable row collection. Inline estimate/key callbacks change every render. */
  rows: readonly unknown[];
  count: number;
  getScrollElement: () => HTMLElement | null;
  estimateSize: (index: number) => number;
  getItemKey?: (index: number) => string | number;
  overscan?: number;
  paddingStart?: number;
  paddingEnd?: number;
  rangeExtractor?: (range: Range) => number[];
  observeElementRect?: (instance: RectInstance, cb: (rect: { width: number; height: number }) => void) => () => void;
}

export function useVirtualizer(options: VirtualizerOptions) {
  const optsRef = useRef(options);
  optsRef.current = options;
  const layoutRef = useRef({
    rows: null as readonly unknown[] | null,
    starts: [] as number[],
    sizes: [] as number[],
    measured: new Map<string | number, number>(),
    dirty: 0,
  });
  const scrollOffsetRef = useRef(0);
  const viewportRef = useRef(600);
  const rangeRef = useRef<Range>({ startIndex: 0, endIndex: 0, overscan: options.overscan ?? 5, count: options.count });
  const [, force] = useReducer((n: number) => n + 1, 0);
  const binding = useRef<{ el: HTMLElement; dispose: () => void } | null>(null);
  const observer = useRef<ResizeObserver | null>(null);

  // The list or reader can mount after its first request resolves. Attach
  // once per actual scroll element, even with inline option functions.
  useLayoutEffect(() => {
    const el = options.getScrollElement();
    if (binding.current?.el === el) return;
    binding.current?.dispose();
    binding.current = null;
    if (!el) return;
    const onScroll = () => {
      if (scrollOffsetRef.current === el.scrollTop) return;
      scrollOffsetRef.current = el.scrollTop;
      force();
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    const stop = (options.observeElementRect ?? observeElementRect)({ scrollElement: el }, ({ height }) => {
      if (height > 0 && height !== viewportRef.current) {
        viewportRef.current = height;
        force();
      }
    });
    binding.current = { el, dispose: () => {
      el.removeEventListener("scroll", onScroll);
      stop();
    } };
  });
  useLayoutEffect(() => () => {
    binding.current?.dispose();
    binding.current = null;
    observer.current?.disconnect();
    observer.current = null;
  }, []);

  const { count, paddingStart = 0, paddingEnd = 0, overscan = 5 } = options;
  const layout = layoutRef.current;
  const { starts, sizes, measured } = layout;
  if (layout.rows !== options.rows || starts.length !== count || starts[0] !== paddingStart) {
    layout.rows = options.rows;
    layout.dirty = 0;
    starts.length = sizes.length = count;
    if (measured.size > 2 * count) measured.clear();
  }
  // Recompute only after row/height changes. A scroll only needs a binary
  // search over cached offsets and the small visible range.
  for (let i = layout.dirty; i < count; i++) {
    starts[i] = i === 0 ? paddingStart : starts[i - 1] + sizes[i - 1];
    sizes[i] = measured.get(options.getItemKey?.(i) ?? i) ?? Math.max(1, options.estimateSize(i));
  }
  layout.dirty = count;
  const totalSize = count ? starts[count - 1] + sizes[count - 1] + paddingEnd : paddingStart;
  const scrollOffset = scrollOffsetRef.current;
  const viewport = viewportRef.current;
  let startIdx = 0;
  let high = count - 1;
  while (startIdx < high) {
    const mid = (startIdx + high) >>> 1;
    if (starts[mid] + sizes[mid] <= scrollOffset) startIdx = mid + 1;
    else high = mid;
  }
  let endIdx = startIdx;
  while (endIdx < count - 1 && starts[endIdx] < scrollOffset + viewport) endIdx++;
  const rawRange: Range = {
    startIndex: count ? startIdx : 0,
    endIndex: count ? endIdx : 0,
    overscan,
    count,
  };
  rangeRef.current = rawRange;
  const indices = options.rangeExtractor
    ? options.rangeExtractor(rawRange)
    : defaultRangeExtractor(rawRange);
  const items: VirtualItem[] = indices.map((index) => ({
    key: options.getItemKey ? options.getItemKey(index) : index,
    index,
    start: starts[index] ?? 0,
    size: sizes[index] ?? 0,
    end: (starts[index] ?? 0) + (sizes[index] ?? 0),
    lane: 0,
  }));
  const itemsRef = useRef<VirtualItem[]>(items);
  itemsRef.current = items;
  const totalRef = useRef(totalSize);
  totalRef.current = totalSize;

  const controllerRef = useRef<{
    getVirtualItems: () => VirtualItem[];
    getTotalSize: () => number;
    measure: () => void;
    measureElement: (el: HTMLElement | null) => void;
    scrollToIndex: (index: number, opts?: { align?: "start" | "center" | "end" | "auto" }) => void;
    readonly range: Range | null;
    readonly scrollOffset: number | null;
  } | null>(null);

  if (!controllerRef.current) {
    const measureOne = (el: HTMLElement) => {
      const idx = Number(el.dataset.index);
      const opts = optsRef.current;
      if (!Number.isInteger(idx) || idx < 0 || idx >= opts.count) return;
      const key = opts.getItemKey?.(idx) ?? idx;
      const height = el.getBoundingClientRect().height;
      const layout = layoutRef.current;
      if (height > 0 && layout.measured.get(key) !== height) {
        layout.measured.set(key, height);
        layout.dirty = Math.min(layout.dirty, idx);
        force();
      }
    };
    const measureCallback = (el: HTMLElement | null) => {
      if (!el) return;
      if (!observer.current && typeof ResizeObserver !== "undefined") {
        observer.current = new ResizeObserver((entries) => {
          for (const entry of entries) if (entry.target.isConnected) measureOne(entry.target as HTMLElement);
        });
      }
      const current = observer.current;
      current?.observe(el);
      measureOne(el);
      // React 19 calls this cleanup for precisely the row leaving the window.
      return () => current?.unobserve(el);
    };
    controllerRef.current = {
      getVirtualItems: () => itemsRef.current,
      getTotalSize: () => totalRef.current,
      measure: () => {
        layoutRef.current.measured.clear();
        layoutRef.current.dirty = 0;
        force();
      },
      measureElement: measureCallback,
      scrollToIndex: (index: number, opts?: { align?: "start" | "center" | "end" | "auto" }) => {
        const el = optsRef.current.getScrollElement();
        if (!el || index < 0 || index >= optsRef.current.count) return;
        const align = opts?.align ?? "auto";
        let top = layoutRef.current.starts[index];
        const size = layoutRef.current.sizes[index];
        if (align === "auto" && top >= el.scrollTop) {
          if (top + size <= el.scrollTop + viewportRef.current) return;
          top -= viewportRef.current - size;
        }
        if (align === "center") top = top - (viewportRef.current - size) / 2;
        else if (align === "end") top = top - viewportRef.current + size;
        el.scrollTo({ top: Math.max(0, top), behavior: "auto" });
      },
      get range() { return rangeRef.current; },
      get scrollOffset() { return scrollOffsetRef.current; },
    };
  }
  return controllerRef.current;
}
// </FILEBOX_SPECIFIC_CODE>
