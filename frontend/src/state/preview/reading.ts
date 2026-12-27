import {
  createContext, createElement, useContext, useLayoutEffect, useMemo, type ReactNode,
} from 'react';
import { PDF_ZOOM_OPTIONS } from './pdfZoom';

interface Offset { top: number; left: number }
export type ViewerState =
  | ({ kind: 'markdown'; block?: number; offset?: number } & Offset)
  | { kind: 'csv'; view: 'table' | 'raw'; outer: Offset; table?: Offset; raw?: Offset; record?: number }
  | { kind: 'pdf'; page: number; fraction: number; left: number; zoom: 'fit' | number }
  | { kind: 'image'; zoom: number; rotation: number; x: number; y: number; width: number }
  | { kind: 'monaco'; line: number; wrap: boolean; atEnd?: boolean; version?: number; viewState?: unknown }
  | { kind: 'office'; sheet: number; label?: string; labels?: readonly string[] }
  | { kind: 'html'; opened: true };

export type ReadingSnapshot = Readonly<Record<string, ViewerState>>;

interface Mount {
  capture?: () => ViewerState | undefined;
}

// No broadcasts. Scrolling one document must not invalidate the layout or
// the other pane. A mount token is local to a tab and an Office output.
export class ReadingStore {
  private records = new Map<string, ReadingSnapshot>();
  private mounts = new Map<string, Map<string, Mount>>();

  snapshot(id: string): ReadingSnapshot | undefined {
    // Especially for Monaco, the complete editor state is only needed when
    // copying, closing, saving the workspace or disposing the renderer.
    this.mounts.get(id)?.forEach((mount, slot) => this.flush(id, slot, mount));
    return this.records.get(id);
  }

  restore(id: string, snapshot: ReadingSnapshot | undefined) {
    this.remove(id);
    if (snapshot) this.records.set(id, snapshot);
  }

  remove(id: string) {
    this.mounts.delete(id);
    this.records.delete(id);
  }

  clear() {
    this.mounts.clear();
    this.records.clear();
  }

  attach(id: string, slot: string, mount: Mount) {
    const slots = this.mounts.get(id) ?? new Map<string, Mount>();
    this.mounts.set(id, slots);
    slots.set(slot, mount);
    return () => {
      if (slots.get(slot) !== mount || this.mounts.get(id) !== slots) return;
      this.flush(id, slot, mount);
      slots.delete(slot);
      if (!slots.size) this.mounts.delete(id);
    };
  }

  read(id: string, slot: string) {
    return this.records.get(id)?.[slot];
  }

  save(id: string, slot: string, mount: Mount, state: ViewerState) {
    if (this.mounts.get(id)?.get(slot) !== mount) return;
    const previous = this.records.get(id);
    // A conversion can insert, remove or reorder worksheets. Remap the
    // child anchors before any new output starts reading. Persisted records
    // deliberately have no worksheet names, so those use numeric slots.
    const before = previous?.main;
    if (slot === 'main' && state.kind === 'office' && state.labels && before?.kind === 'office'
      && before.labels && before.labels !== state.labels) {
      const next: Record<string, ViewerState> = { main: state };
      const old = new Map(before.labels.map((label, i) => [label, i]));
      state.labels.forEach((label, i) => {
        const index = old.get(label);
        const anchor = index != null && previous?.['output:' + index];
        if (anchor) next['output:' + i] = anchor;
      });
      this.records.set(id, next);
      return;
    }
    this.records.set(id, { ...previous, [slot]: state });
  }

  private flush(id: string, slot: string, mount: Mount) {
    const state = mount.capture?.();
    if (state) this.save(id, slot, mount, state);
  }
}

interface Scope { store: ReadingStore; id: string; slot: string }
const ReadingContext = createContext<Scope | null>(null);

export function ReadingScope({ store, id, children }: Omit<Scope, 'slot'> & { children: ReactNode }) {
  const value = useMemo(() => ({ store, id, slot: 'main' }), [store, id]);
  return createElement(ReadingContext.Provider, { value }, children);
}

export function ReadingOutput({ slot, children }: { slot: string; children: ReactNode }) {
  const scope = useContext(ReadingContext);
  const value = useMemo(() => scope && { ...scope, slot: 'output:' + slot }, [scope, slot]);
  return createElement(ReadingContext.Provider, { value }, children);
}

export function useReading<K extends ViewerState['kind']>(kind: K) {
  type State = Extract<ViewerState, { kind: K }>;
  const scope = useContext(ReadingContext);
  const reader = useMemo(() => {
    const mount: Mount = {};
    return {
      attach: () => scope?.store.attach(scope.id, scope.slot, mount),
      read(): State | undefined {
        const value = scope?.store.read(scope.id, scope.slot);
        return value?.kind === kind ? value as State : undefined;
      },
      save(state: State) {
        scope?.store.save(scope.id, scope.slot, mount, state);
      },
      capture(current?: () => State | undefined) {
        mount.capture = current;
      },
    };
  }, [scope, kind]);
  // Flush before refs are disconnected or the editor disposes its model.
  useLayoutEffect(() => reader.attach(), [reader]);
  return reader;
}

function record(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function number(value: unknown, min = 0, max = 1e8): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function index(value: unknown, min = 0): value is number {
  return number(value, min) && Number.isInteger(value);
}

function offset(value: unknown) {
  if (record(value) && number(value.top) && number(value.left)) {
    return { top: value.top, left: value.left };
  }
}

// Whitelist on both sides of the storage boundary. Never persist editor
// contributions, HTML/session state, sheet names, source data or selections.
function compactState(value: unknown): ViewerState | undefined {
  if (!record(value)) return;
  const { kind } = value;
  switch (kind) {
    case 'monaco':
      if (index(value.line, 1) && typeof value.wrap === 'boolean') {
        return { kind, line: value.line, wrap: value.wrap };
      }
      break;
    case 'markdown': {
      const pos = offset(value);
      if (pos) {
        const block = index(value.block) && number(value.offset, -1e8)
          ? { block: value.block, offset: value.offset } : {};
        return { kind, ...pos, ...block };
      }
      break;
    }
    case 'csv': {
      const outer = offset(value.outer);
      if (outer && (value.view === 'table' || value.view === 'raw')) {
        return {
          kind, view: value.view, outer, table: offset(value.table), raw: offset(value.raw),
          record: index(value.record) ? value.record : undefined,
        };
      }
      break;
    }
    case 'pdf': {
      const { page, fraction, left, zoom } = value;
      if (index(page, 1) && number(fraction, -1, 1) && number(left, 0, 1)
        && (zoom === 'fit' || (typeof zoom === 'number' && PDF_ZOOM_OPTIONS.some(o => o.value === zoom)))) {
        return { kind, page, fraction, left, zoom };
      }
      break;
    }
    case 'image': {
      const { zoom, rotation, x, y, width } = value;
      if (number(x, -1e8) && number(y, -1e8) && number(width) && number(zoom, 0.1, 5)
        && number(rotation, 0, 270) && rotation % 90 === 0) {
        return { kind, zoom, rotation, x, y, width };
      }
      break;
    }
    case 'office':
      if (index(value.sheet)) return { kind, sheet: value.sheet };
  }
}

export function compactReading(snapshot: unknown): ReadingSnapshot | undefined {
  if (!record(snapshot)) return;
  const main = compactState(snapshot.main);
  if (!main) return;
  const result: Record<string, ViewerState> = { main };
  if (main.kind === 'office') {
    // Retain the selected sheet even if this workbook has hundreds of tabs.
    const selected = 'output:' + main.sheet;
    const slots = [selected, ...Object.keys(snapshot).filter(s => s !== selected)].slice(0, 20);
    for (const slot of slots) {
      if (!/^output:\d{1,8}$/.test(slot)) continue;
      const child = compactState(snapshot[slot]);
      if (child?.kind === 'pdf' || child?.kind === 'csv') result[slot] = child;
    }
  }
  return result;
}
