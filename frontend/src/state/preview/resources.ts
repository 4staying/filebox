import { fileRawUrl, friendlyMessage, type OfficePreviewOutput, type FileStat } from '../../api/client';
import { isAccessDenied, statPath } from '../../api/filesystem';
import { convertOfficePreview, fetchPreviewBody } from '../../api/preview';
import { extractErrorCode, retryAsync } from '../../api/retry';
import { readOfficePdfPreviewPref } from '../../components/officePreviewSupport';
import { previewExtOf, previewFormat } from '../../components/previewFormats';
import type { PreviewTab } from '../previewTabs';

const MiB = 1024 * 1024;
const FRESH_MS = 2_000;
export const PREVIEW_SIZE_THRESHOLDS = {
  image: 15 * MiB, pdf: 15 * MiB, ipynb: 15 * MiB,
  text: 2 * MiB, csv: 2 * MiB, markdown: 2 * MiB, html: 2 * MiB,
};

type Format = ReturnType<typeof previewFormat>;
type FileRef = Pick<PreviewTab, 'agentId' | 'root' | 'path'>;
type Reader = FileRef & {
  key: string;
  id: string;
  format: Format;
  threshold: number;
  parent?: string;
  // Standalone raw hooks already know their URL and completed their gate.
  url?: string;
};
type Metadata = Pick<FileStat, 'size' | 'modified' | 'permissions'>;
type RequestMode = 'check' | 'refresh' | 'confirm';

export interface ResourceSnapshot {
  status: 'idle' | 'checking' | 'confirm' | 'loading' | 'ready' | 'changed' | 'error' | 'cancelled';
  error: string | null;
  version: number;
  size: number | null;
  received: number;
  total: number | null;
  slow: boolean;
  retrying: boolean;
  reconnecting: boolean;
  message: string;
  data: ArrayBuffer | null;
  mime: string;
  text: string | null;
  outputs: OfficePreviewOutput[] | null;
}

const EMPTY: ResourceSnapshot = {
  status: 'idle', version: 0, size: null, error: null, received: 0, total: null,
  slow: false, retrying: false, reconnecting: false, message: '', data: null, mime: '', text: null, outputs: null,
};
const CANCELLED: ResourceSnapshot = { ...EMPTY, status: 'cancelled', error: 'Cancelled' };

interface Slot {
  source: Reader;
  readers: Set<string>;
  cancelled: Map<string, ResourceSnapshot>;
  snapshot: ResourceSnapshot;
  checkedAt: number;
  touched: number;
  reuses: number;
  metadata?: Metadata;
  approved?: Metadata;
  pending?: Metadata;
  // Object identity is the request generation. Late completions from
  // aborted generations cannot publish, even for the same key after reopen.
  job?: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  reqId?: string | null;
  queued?: RequestMode;
}

function sameAttributes(a: Metadata, b: Metadata) {
  return a.size === b.size && (a.permissions ?? null) === (b.permissions ?? null);
}

function sameMetadata(a: Metadata | undefined, b: Metadata) {
  return !!a && sameAttributes(a, b) && a.modified === b.modified;
}

// OfficeOutputProvider keys a conversion by source version and cache path.
// Once loaded, its bytes live until the source is replaced or evicted. Only
// the source owns change/offline notices and can regenerate the conversion.
function loadedOfficeOutput(slot: Slot) {
  return !!slot.source.parent && slot.snapshot.version > 0;
}

function weight(s: ResourceSnapshot) {
  if (s.data) return s.data.byteLength;
  if (s.text !== null) return 2 * s.text.length;
  return s.outputs?.reduce((n, item) => n + 2 * (item.label.length + item.cache_key.length) + 64, 0) ?? 0;
}

function isDenied(error: unknown) {
  const status = (error as { status?: number })?.status;
  return status === 401 || status === 403 || isAccessDenied(error) || [
    'unauthorized', 'session_expired', 'path_denied', 'denied_sensitive_path',
    'root_unavailable', 'invalid_root_name', 'Path is outside root',
  ].includes(extractErrorCode(error));
}

function isMissing(error: unknown) {
  // A Hub without a registration yet can also return HTTP 404.
  if (extractErrorCode(error) === 'backend_offline') return false;
  return (error as { status?: number })?.status === 404 ||
    ['not_found', 'file_unavailable', 'file_not_found', 'path_not_found', 'office_source_unavailable'].includes(extractErrorCode(error));
}

/**
 * File IO belongs to the set of visible readers. A status subscriber or a
 * parked DOM node never acquires a read. There is no speculative prefetch.
 */
export class ResourceStore {
  private slots = new Map<string, Slot>();
  private listeners = new Map<string, Set<() => void>>();
  private foreground: Reader[] = [];
  private outputs = new Set<Reader>();
  private narrow = false;
  private offline = false;
  private cache = true;
  private version = 0;
  private sequence = 0;
  private revoke: (key: string) => void;

  constructor(revoke: (key: string) => void = () => {}) {
    this.revoke = revoke;
  }

  get(key: string, owner?: string): ResourceSnapshot {
    const slot = this.slots.get(key);
    return (owner ? slot?.cancelled.get(owner) : undefined) ?? slot?.snapshot ?? EMPTY;
  }

  active(key: string, owner: string) {
    const slot = this.slots.get(key);
    return !this.offline && !!slot?.readers.has(owner) && !slot.cancelled.has(owner) && !slot.snapshot.reconnecting;
  }

  subscribe(key: string, listener: () => void) {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, set = new Set());
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(key);
    };
  }

  private notify(key: string) {
    this.listeners.get(key)?.forEach(listener => listener());
  }

  private publish(slot: Slot, patch: Partial<ResourceSnapshot>) {
    // Cancelling just one refresh hides its progress for that viewer.
    // All viewers, including that one, switch to the same published result.
    if (patch.status && patch.status !== 'loading' && patch.status !== 'checking') {
      for (const [owner, state] of slot.cancelled) {
        if (state.version || (patch.version === 0 && patch.status !== 'cancelled')) slot.cancelled.delete(owner);
      }
    }
    slot.snapshot = { ...slot.snapshot, ...patch };
    this.notify(slot.source.key);
  }

  reconcile(readers: readonly PreviewTab[], narrow: boolean, officeCapable = true) {
    this.narrow = narrow;
    this.foreground = [];
    for (const tab of readers) {
      if (tab.entry.denied || tab.entry.entry_type === 'directory') continue;
      const ext = previewExtOf(tab.path);
      const format = previewFormat(ext);
      if (format === 'download' || (format === 'office' && (!officeCapable || !readOfficePdfPreviewPref()))) continue;
      const threshold = format === 'office' ? Infinity : PREVIEW_SIZE_THRESHOLDS[ext === 'ipynb' ? ext : format];
      const { id, agentId, root, path, resourceKey: key } = tab;
      this.foreground.push({ id, key, agentId, root, path, threshold, format });
    }
    this.sync();
  }

  // Direct viewer mounts outside the shell use the same scheduler and loaders.
  standalone(reader: Reader) {
    this.foreground = [reader];
    this.sync();
  }

  // A worksheet only holds a lease while its source tab is visible.
  mountOutput(reader: Reader) {
    this.outputs.add(reader);
    this.sync();
    return () => {
      this.outputs.delete(reader);
      this.sync();
    };
  }

  private sync() {
    const desired = new Map<string, Set<string>>();
    const acquire = (r: Reader) => {
      if (!this.slots.has(r.key)) {
        this.slots.set(r.key, {
          source: r, readers: new Set(), cancelled: new Map(), snapshot: EMPTY, checkedAt: 0, touched: 0, reuses: 0,
        });
      }
      if (!desired.has(r.key)) desired.set(r.key, new Set());
      desired.get(r.key)!.add(r.id);
    };
    this.foreground.forEach(acquire);
    for (const output of this.outputs) {
      if (output.parent && desired.get(output.parent)?.has(output.id)) acquire(output);
    }

    for (const [key, slot] of this.slots) {
      const next = desired.get(key) ?? new Set<string>();
      const entered = [...next].some(id => !slot.readers.has(id));
      const readerChange = entered || next.size !== slot.readers.size;
      if (entered) {
        slot.touched = ++this.sequence;
        // Count a return from the background once, even for a shared file.
        if (!slot.readers.size) slot.reuses = slot.snapshot.version ? Math.min(3, slot.reuses + 1) : 0;
      }
      for (const id of slot.cancelled.keys()) if (!next.has(id)) slot.cancelled.delete(id);
      slot.readers = next;
      if (readerChange) this.notify(key);
      if (!this.needed(slot)) {
        if (slot.job || slot.queued) {
          this.stop(slot);
          slot.checkedAt = 0;
          this.publish(slot, slot.snapshot.version
            ? { status: 'ready', retrying: false, slow: false }
            : EMPTY);
        }
      } else if (entered) {
        // Changing worksheets can leave the source tab active throughout.
        const parent = slot.source.parent && this.slots.get(slot.source.parent);
        if (parent && this.needed(parent)) this.queue(parent, 'check');
        this.queue(slot, 'check');
      }
    }
    this.evict();
    this.pump();
  }

  private needed(slot: Slot) {
    return slot.readers.size > slot.cancelled.size;
  }

  private stop(slot: Slot) {
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = undefined;
    slot.reqId = null;
    slot.queued = undefined;
    const job = slot.job;
    slot.job = undefined;
    job?.abort();
  }

  private dropOutputs(key: string) {
    for (const output of this.outputs) if (output.parent === key) this.outputs.delete(output);
    for (const [k, slot] of this.slots) {
      if (slot.source.parent === key) this.drop(k, slot);
    }
  }

  private drop(key: string, slot: Slot) {
    this.stop(slot);
    this.slots.delete(key);
    this.notify(key);
  }

  markMissing(key: string) {
    const slot = this.slots.get(key);
    if (!slot) return;
    this.stop(slot);
    this.fail(slot, { status: 404 });
    this.pump();
  }

  invalidate(key: string) {
    this.foreground = this.foreground.filter(r => r.key !== key);
    this.dropOutputs(key);
    const slot = this.slots.get(key);
    if (slot) this.drop(key, slot);
    this.pump();
  }

  clear() {
    this.foreground = [];
    this.outputs.clear();
    for (const [key, slot] of this.slots) this.drop(key, slot);
  }

  setCacheEnabled(enabled: boolean) {
    this.cache = enabled;
    this.evict();
  }

  private evict() {
    const budget = this.cache ? (this.narrow ? 16 : 64) * MiB : 0;
    const inactive = [...this.slots.values()].filter(s => !this.needed(s) && weight(s.snapshot) > 0);
    if (inactive.reduce((n, slot) => n + weight(slot.snapshot), 0) <= budget) return;
    // Give each reuse the weight of two activations, capped at six.
    // Frequently read files still age out as the user moves on.
    const priority = (s: Slot) => s.touched + 2 * s.reuses;
    inactive.sort((a, b) => priority(b) - priority(a) || b.touched - a.touched);
    let remaining = budget;
    const retained = new Set<Slot>();
    for (const slot of inactive) {
      if (retained.has(slot) || !this.slots.has(slot.source.key)) continue;
      // A converted worksheet or PDF is usable only with its manifest.
      // Charge the manifest once even when several sheets are retained.
      const parent = slot.source.parent ? this.slots.get(slot.source.parent) : undefined;
      const overhead = parent && !retained.has(parent) && !this.needed(parent) ? weight(parent.snapshot) : 0;
      const bytes = weight(slot.snapshot) + overhead;
      if (bytes <= remaining) {
        remaining -= bytes;
        retained.add(slot);
        if (parent) retained.add(parent);
        continue;
      }
      // Keep only the version-bound large-file approval. HTML has no body
      // here and its sandbox is never reconstructed by cache pressure.
      if (slot.source.format === 'office') this.dropOutputs(slot.source.key);
      slot.checkedAt = 0;
      this.publish(slot, EMPTY);
    }
  }

  setOffline(offline: boolean, reconnected = false) {
    if (this.offline === offline && !reconnected) return;
    this.offline = offline;
    // A replacement socket can arrive without an intervening offline poll.
    // Retire its predecessor's jobs even in that case. Parked tabs wait for
    // their next lease, just like an ordinary return from the background.
    if (!offline && !reconnected) return this.revalidate(true);
    for (const slot of this.slots.values()) {
      this.stop(slot);
      slot.checkedAt = 0;
      if (loadedOfficeOutput(slot)) continue;
      if (reconnected) slot.pending = undefined;
      if (reconnected && slot.source.format === 'office') {
        // Converted outputs belong to the former Agent process.
        this.dropOutputs(slot.source.key);
        this.publish(slot, EMPTY);
      }
      if (offline && this.needed(slot)) {
        this.publish(slot, {
          status: 'error', error: 'The agent is offline.', slow: false, retrying: false,
          // A failed health poll alone does not replace the Agent.
          reconnecting: slot.snapshot.reconnecting || (reconnected && !!slot.snapshot.version),
        });
      } else if (reconnected && slot.snapshot.version) {
        this.publish(slot, { reconnecting: true });
      }
    }
    if (!offline) this.revalidate(true);
  }

  revalidate(force = false) {
    for (const slot of this.slots.values()) {
      if (force) slot.checkedAt = 0;
      if (this.needed(slot)) this.queue(slot, 'check');
    }
    this.pump();
  }

  refresh(key: string) {
    const slot = this.slots.get(key);
    if (!slot) return;
    slot.cancelled.clear();
    slot.checkedAt = 0;
    if (this.needed(slot)) {
      this.queue(slot, 'refresh');
      this.pump();
    }
  }

  confirm(key: string) {
    const slot = this.slots.get(key);
    if (!slot?.pending || slot.snapshot.status !== 'confirm' || !this.needed(slot)) return;
    this.queue(slot, 'confirm');
    this.pump();
  }

  cancel(key: string, owner: string) {
    const slot = this.slots.get(key);
    if (!slot?.readers.has(owner)) return;
    // A cancelled access check cannot leave the old body on display. Keep
    // this reader cancelled across visibility changes until an explicit retry.
    const cancelled: ResourceSnapshot = slot.snapshot.reconnecting
      ? { ...CANCELLED, error: 'Refresh cancelled.' } : CANCELLED;
    const keep = slot.snapshot.version && !slot.snapshot.reconnecting;
    slot.cancelled.set(owner, keep
      ? { ...slot.snapshot, status: 'ready', retrying: false, slow: false } : cancelled);
    if (!this.needed(slot)) {
      this.stop(slot);
      this.publish(slot, keep
        ? { status: 'cancelled', error: 'Refresh cancelled.', retrying: false, slow: false }
        : cancelled);
      this.pump();
    } else this.notify(key);
  }

  retry(key: string, owner: string) {
    const slot = this.slots.get(key);
    if (!slot?.readers.has(owner)) return;
    if (slot.cancelled.delete(owner) && (slot.job || slot.queued || slot.snapshot.version)) {
      this.notify(key);
      return;
    }
    // The Agent can evict a converted file independently. If its data is
    // no longer available, retry from the original source.
    this.refresh(slot.source.parent && !slot.snapshot.version ? slot.source.parent : key);
  }

  officeProgress(key: string, data: Record<string, unknown>) {
    const slot = this.slots.get(key);
    if (!slot?.reqId || slot.reqId !== data.req_id || typeof data.message !== 'string') return;
    this.publish(slot, { message: data.message });
  }

  // Session-based formats (e.g. HTML) have secondary, per-viewer errors.
  reportError(key: string, owner: string, version: number, error: unknown) {
    const slot = this.slots.get(key);
    if (slot?.snapshot.version === version && this.active(key, owner) && (isDenied(error) || isMissing(error))) {
      this.stop(slot);
      this.fail(slot, error);
      this.pump();
    }
  }

  private queue(slot: Slot, mode: RequestMode) {
    if (mode === 'check' && loadedOfficeOutput(slot)) return;
    if (this.offline) {
      this.publish(slot, { status: 'error', error: 'The agent is offline.' });
      return;
    }
    if (mode === 'check') {
      if (slot.job || slot.queued || (slot.checkedAt && Date.now() - slot.checkedAt < FRESH_MS)) return;
    } else this.stop(slot);
    slot.queued = mode;
    this.publish(slot, {
      // Rechecking an unconfirmed large file must never temporarily make
      // its previous size look like approval to a session-based viewer.
      ...(!slot.snapshot.version ? EMPTY : {}),
      status: 'checking',
      error: null, received: 0, total: null, retrying: false, slow: false, message: '',
    });
  }

  private pump() {
    if (this.offline) return;
    let available = this.narrow ? 1 : 2;
    for (const slot of this.slots.values()) if (slot.job) available--;
    for (const slot of this.slots.values()) {
      if (available <= 0) break;
      if (!slot.queued || !this.needed(slot)) continue;
      available--;
      const mode = slot.queued;
      slot.queued = undefined;
      const job = new AbortController();
      slot.job = job;
      slot.timer = setTimeout(() => {
        if (slot.job === job) this.publish(slot, { slow: true });
      }, 8_000);
      void this.read(slot, job, mode).catch(error => {
        if (slot.job === job) this.fail(slot, error);
      }).finally(() => {
        if (slot.job !== job) return;
        clearTimeout(slot.timer);
        slot.timer = undefined;
        slot.reqId = null;
        slot.job = undefined;
        this.pump();
      });
    }
  }

  private fail(slot: Slot, error: unknown) {
    const { key, parent } = slot.source;
    slot.checkedAt = 0;
    if (isDenied(error)) {
      const source = parent ?? key;
      this.invalidate(source);
      this.revoke(source);
      return;
    }
    const gone = isMissing(error);
    if (gone) {
      slot.approved = slot.metadata = slot.pending = undefined;
      this.dropOutputs(key);
    }
    this.publish(slot, {
      ...(gone ? EMPTY : {}), status: 'error', retrying: false, slow: false,
      error: gone ? 'The file is no longer available.' : friendlyMessage(error),
    });
  }

  private async read(slot: Slot, job: AbortController, mode: RequestMode) {
    const { agentId, root, path, format, url, threshold } = slot.source;
    const { signal } = job;
    const retry = () => {
      if (slot.job === job) this.publish(slot, { retrying: true });
    };
    const metadata = url ? { size: 0, modified: null }
      : await retryAsync((_, attempt) => statPath(agentId, root, path, attempt, slot.snapshot.reconnecting), {
          maxAttempts: 3, maxDurationMs: 90_000, agentId, signal, onRetry: retry,
        });
    if (slot.job !== job) return;
    if (!metadata) throw { error: 'not_found' };
    if ('denied' in metadata && metadata.denied) throw { error: 'permission_denied' };
    if ('entry_type' in metadata && metadata.entry_type === 'directory') throw { error: 'not_found' };

    const { size } = metadata;
    const previous = slot.snapshot.version ? slot.metadata : undefined;
    const reconnecting = slot.snapshot.reconnecting;
    // An ordinary path without an mtime cannot reuse an earlier approval.
    // A converted sheet/PDF also has its version bound into the slot key.
    const versioned = !!metadata.modified || !!slot.source.parent;
    if (!versioned || !sameMetadata(slot.approved, metadata)) slot.approved = undefined;
    // The file can change while the size prompt is open. Apply a click only
    // to the metadata the reader saw, and check the CSV limit again below.
    if (!sameMetadata(slot.pending, metadata)) slot.pending = undefined;
    if (mode === 'confirm' && slot.pending) slot.approved = metadata;
    const changed = !versioned || !sameMetadata(previous, metadata);
    if (previous && mode === 'check' && (!reconnecting || !changed)) {
      slot.checkedAt = Date.now();
      if (changed && slot.pending) {
        this.publish(slot, { status: 'confirm', size, retrying: false, slow: false });
        return;
      }
      // A missing timestamp on either side leaves the comparison uncertain
      // unless size or permissions already establish a change.
      const uncertain = (!previous.modified || !metadata.modified) && sameAttributes(previous, metadata);
      this.publish(slot, {
        status: changed ? 'changed' : 'ready', retrying: false, slow: false, reconnecting: false,
        size: previous.size,
        message: uncertain ? 'Could not verify the file version.' : '',
      });
      return;
    }

    // A different or unverifiable file on a new registration must pass
    // the original size gate before a new body or sandbox can be opened.
    // This format has a hard parser cap in addition to the shared warning.
    if (format === 'csv' && size > 15 * MiB) {
      this.publish(slot, { ...EMPTY, size, status: 'error', error: 'CSV is too large to preview.' });
      return;
    }
    if (size >= threshold && !slot.approved) {
      slot.pending = metadata;
      slot.checkedAt = Date.now();
      this.publish(slot, { ...(reconnecting ? EMPTY : {}), status: 'confirm', size, slow: false, retrying: false });
      return;
    }
    slot.pending = undefined;
    this.publish(slot, { ...(reconnecting ? EMPTY : {}), status: 'loading', size, total: size, retrying: false });
    const force = mode !== 'check' || reconnecting;
    let body: Partial<ResourceSnapshot> = {};
    if (format === 'office') {
      body.outputs = await convertOfficePreview(agentId, root, path, force, signal, (reqId, message) => {
        if (slot.job !== job) return;
        slot.reqId = reqId;
        this.publish(slot, { message });
      });
    } else if (format !== 'html') {
      const asText = format === 'text' || format === 'csv' || format === 'markdown';
      // At or above the threshold only the confirmed byte count is allowed.
      const maxBytes = size >= threshold ? size : threshold - 1;
      body = await fetchPreviewBody(url ?? fileRawUrl(agentId, root, path), agentId, asText, force, signal,
        (received, total) => {
          if (slot.job === job) this.publish(slot, { received, total, retrying: false });
        }, retry, maxBytes);
    }
    if (slot.job !== job) return;
    if (format === 'office' && previous) this.dropOutputs(slot.source.key);
    slot.metadata = metadata;
    slot.checkedAt = Date.now();
    this.publish(slot, {
      ...body, status: 'ready', version: ++this.version, retrying: false, slow: false, error: null,
    });
  }
}
