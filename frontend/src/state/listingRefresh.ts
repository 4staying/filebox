// Serial snapshot reads for an invalidation stream. Never debounce an active
// burst indefinitely, and keep only a bounded replay window per batch.
const BATCH_MS = 40;
const MAX_SNAPSHOT_DELAY_MS = 1000;
const HISTORY_LIMIT = 256;

function remember(ids: Set<string>, id: string) {
  ids.add(id);
  if (ids.size > HISTORY_LIMIT) ids.delete(ids.values().next().value!);
}

// A watermark is the last Hub sequence issued before dispatching a read.
// IDs from different Hub processes have no ordering relationship.
function watermark(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { stream, sequence } = value as Record<string, unknown>;
  if (typeof stream !== 'string' || !stream || typeof sequence !== 'number'
    || !Number.isSafeInteger(sequence) || sequence < 0) return null;
  return { stream, sequence };
}

export interface ListingChange {
  watermark?: unknown;
  id?: string;
  // A read that started before a cleanup must never republish deleted rows.
  cleanup?: boolean;
}

interface SnapshotSource<T> {
  read: (signal: AbortSignal) => Promise<T>;
  onStart: () => void;
  onInvalidate: () => void;
  onSnapshot: (data: T, refreshing: boolean) => void;
  onError: (error: unknown) => void;
}

export function startListingRefresh<T extends { watermark?: unknown }>(source: SnapshotSource<T>) {
  const controller = new AbortController();
  const { signal } = controller;
  const synced = new Set<string>();
  let pending = new Set<string>();
  let reading: Set<string> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let cleaned = false;
  let repeated = false;
  let lastPublished = Date.now();
  let covered: ReturnType<typeof watermark> = null;

  function schedule() {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      source.onStart();
      void load();
    }, BATCH_MS);
  }

  async function load() {
    const batch = pending;
    reading = batch;
    pending = new Set();
    dirty = false;
    cleaned = false;
    repeated = false;
    let published = false;
    try {
      const data = await source.read(signal);
      if (signal.aborted) return;
      // A short burst gets just its final snapshot. During a continuous
      // stream publish at least every second when successful reads are available.
      if (!dirty || (!cleaned && Date.now() - lastPublished >= MAX_SNAPSHOT_DELAY_MS)) {
        source.onSnapshot(data, dirty);
        covered = watermark(data.watermark);
        lastPublished = Date.now();
        published = true;
      }
    } catch (error) {
      if (signal.aborted) return;
      // Never acknowledge a failed read. A matching notification received
      // during the read earns one more attempt, just like one arriving later.
      if (repeated) dirty = true;
      if (!dirty || Date.now() - lastPublished >= MAX_SNAPSHOT_DELAY_MS) source.onError(error);
    } finally {
      reading = null;
      // A suppressed snapshot carries no guarantee for the UI. Carry its
      // IDs forward until a read is published or fails without a successor.
      if (published) {
        for (const id of batch) remember(synced, id);
      } else if (dirty) {
        for (const id of pending) remember(batch, id);
        pending = batch;
      }
      if (dirty && !signal.aborted) schedule();
    }
  }

  function invalidate({ id, cleanup, watermark: raw }: ListingChange = {}) {
    if (signal.aborted) return;
    const change = watermark(raw);
    if (change && covered && change.stream === covered.stream && change.sequence <= covered.sequence) return;
    if (id) {
      if (synced.has(id) || pending.has(id)) return;
      if (reading?.has(id)) {
        repeated = true;
        return;
      }
      remember(pending, id);
    }
    if (cleanup) source.onInvalidate();
    if (reading) {
      dirty = true;
      if (cleanup) cleaned = true;
    } else {
      schedule();
    }
  }

  void load();
  return {
    invalidate,
    stop() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}
