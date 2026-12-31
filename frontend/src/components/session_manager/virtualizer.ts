// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); React windowing virtualizer replacing @tanstack/react-virtual.
// Filebox custom module replacing a cc-switch-only dependency (no Tauri/Radix/TanStack/lucide).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useEffect, useReducer, useRef } from "react";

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
  const sizesRef = useRef<Map<number, number>>(new Map());
  const scrollOffsetRef = useRef(0);
  const viewportRef = useRef(600);
  const rangeRef = useRef<Range>({ startIndex: 0, endIndex: 0, overscan: options.overscan ?? 5, count: options.count });
  const [, force] = useReducer((n: number) => n + 1, 0);
  const forceRef = useRef(force);
  forceRef.current = force;

  useEffect(() => {
    const el = options.getScrollElement();
    const onScroll = () => {
      scrollOffsetRef.current = el ? el.scrollTop : 0;
      forceRef.current();
    };
    if (el) {
      scrollOffsetRef.current = el.scrollTop;
      el.addEventListener("scroll", onScroll, { passive: true });
    }
    const obs = options.observeElementRect
      ? options.observeElementRect({ scrollElement: el }, (rect) => {
          if (rect.height > 0) {
            viewportRef.current = rect.height;
            forceRef.current();
          }
        })
      : observeElementRect({ scrollElement: el }, (rect) => {
          if (rect.height > 0) viewportRef.current = rect.height;
          forceRef.current();
        });
    return () => {
      if (el) el.removeEventListener("scroll", onScroll);
      if (typeof obs === "function") obs();
    };
  }, [options.getScrollElement, options.observeElementRect]);

  const count = options.count;
  const paddingStart = options.paddingStart ?? 0;
  const paddingEnd = options.paddingEnd ?? 0;
  const overscan = options.overscan ?? 5;
  const starts: number[] = new Array(count);
  const sizes: number[] = new Array(count);
  let pos = paddingStart;
  for (let i = 0; i < count; i++) {
    starts[i] = pos;
    const sz = sizesRef.current.get(i) ?? Math.max(1, options.estimateSize(i));
    sizes[i] = sz;
    pos += sz;
  }
  const totalSize = count > 0 ? pos + paddingEnd : paddingStart;
  const scrollOffset = scrollOffsetRef.current;
  const viewport = viewportRef.current;

  let startIdx = 0;
  while (startIdx < count - 1 && starts[startIdx] + sizes[startIdx] < scrollOffset) startIdx++;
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
    const measureOne = (index: number, el: HTMLElement) => {
      const h = el.getBoundingClientRect().height;
      if (h > 0 && sizesRef.current.get(index) !== h) {
        sizesRef.current.set(index, h);
        forceRef.current();
      }
    };
    const measureCallback = (el: HTMLElement | null) => {
      if (!el) return;
      const raw = el.getAttribute("data-index");
      const idx = raw === null ? NaN : Number(raw);
      if (Number.isFinite(idx)) measureOne(idx, el);
    };
    controllerRef.current = {
      getVirtualItems: () => itemsRef.current,
      getTotalSize: () => totalRef.current,
      measure: () => {
        sizesRef.current.clear();
        forceRef.current();
      },
      measureElement: measureCallback,
      scrollToIndex: (index: number, opts?: { align?: "start" | "center" | "end" | "auto" }) => {
        const el = optsRef.current.getScrollElement();
        if (!el || index < 0 || index >= optsRef.current.count) return;
        const list = itemsRef.current;
        const found = list.find((it) => it.index === index);
        const align = opts?.align ?? "auto";
        let top = found ? found.start : index * optsRef.current.estimateSize(index);
        const size = found ? found.size : optsRef.current.estimateSize(index);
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
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
