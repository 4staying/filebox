import { cleanupTempFolder, friendlyMessage, readCsrfFromCookie, uploadTempFile, type AgentInfo, type TempCleanupResult, type TempWriteTarget } from '../api/client';

const MAX_PENDING = 256;
const MAX_HISTORY = 512;

export function uploadTarget(agent: AgentInfo) {
  return JSON.stringify([agent.id, agent.temp_root_name, agent.temp_root_path, agent.temp_target_id]);
}

interface UploadItem {
  id: number;
  agentId: string;
  target: string;
  name: string;
  state: 'uploading' | 'done' | 'error';
  pct: number | null;
  message?: string;
}

interface Job {
  item: UploadItem;
  destination: TempWriteTarget;
  file: File;
  limit?: number | null;
}

type ChangeListener = (target: string, requestId?: string, cleanup?: boolean) => void;
interface Cleanup {
  busy: boolean;
  result?: TempCleanupResult;
  error?: string;
}

function failureScope(error: unknown) {
  const e = error as { status?: number; error?: string } | null;
  if (e?.status === 401 || e?.error === 'session_expired' || e?.error === 'csrf_denied') return 'session';
  if (e?.status === 428 || e?.error === 'temp_target_required') return 'protocol';
  if (e?.status === 412 || e?.error === 'temp_target_changed') return 'target';
  return 'file';
}

// One FIFO for this logged-in workspace. Views only subscribe to its snapshots.
// Retain file handles only until the request finishes or the user cancels it.
export function createUploadQueue() {
  let rows: UploadItem[] = [];
  const cleanups = new Map<string, Cleanup>();
  const cleaning = new Map<string, AbortController>();
  const rejected = new Set<string>();
  let cookie = readCsrfFromCookie();
  let pending: Job[] = [];
  let active: { job: Job; controller: AbortController } | null = null;
  let nextId = 0;
  let closed = false;
  const listeners = new Set<() => void>();
  const changes = new Set<ChangeListener>();

  function publish(next: UploadItem[]) {
    rows = next;
    for (const listener of listeners) listener();
  }

  function patch(item: UploadItem, fields: Partial<UploadItem>) {
    publish(rows.map(row => row.id === item.id ? { ...row, ...fields } : row));
  }

  function sameLogin() {
    if (closed) return false;
    if (cookie === readCsrfFromCookie()) return true;
    reset();
    window.dispatchEvent(new CustomEvent('filebox:session-expired'));
    return false;
  }

  function stopAffected(target: string, error: unknown) {
    const scope = failureScope(error);
    if (scope === 'file') return;
    const all = scope !== 'target';
    if (all) {
      closed = true;
      active?.controller.abort();
      active = null;
      for (const controller of cleaning.values()) controller.abort();
      cleaning.clear();
      for (const [key, cleanup] of cleanups) {
        if (cleanup.busy) cleanups.set(key, { busy: false, error: friendlyMessage(error) });
      }
    } else rejected.add(target);
    pending = pending.filter(job => !all && job.item.target !== target);
    publish(rows.map(row => row.state === 'uploading' && (all || row.target === target)
      ? { ...row, state: 'error', pct: null, message: friendlyMessage(error) } : row));
    if (scope === 'session') window.dispatchEvent(new CustomEvent('filebox:session-expired'));
  }

  // Never queue a destructive action behind an upload. The user may clean
  // once the target is idle. Files added during a cleanup wait for its result.
  async function clean(agent: AgentInfo) {
    const target = uploadTarget(agent);
    if (!sameLogin() || !agent.temp_target_id || !agent.temp_root_name || rejected.has(target)
      || cleaning.has(target) || rows.some(row => row.target === target && row.state === 'uploading')) return;
    const controller = new AbortController();
    cleaning.set(target, controller);
    cleanups.set(target, { busy: true });
    publish([...rows]);
    let result: TempCleanupResult | undefined;
    try {
      result = await cleanupTempFolder({ agentId: agent.id, targetId: agent.temp_target_id }, controller.signal);
      if (!controller.signal.aborted) cleanups.set(target, { busy: false, result });
    } catch (error) {
      if (controller.signal.aborted) return;
      cleanups.set(target, { busy: false, error: friendlyMessage(error) });
      stopAffected(target, error);
    } finally {
      if (cleaning.get(target) === controller) {
        cleaning.delete(target);
        publish([...rows]);
        // The Agent may have removed a prefix even on failure.
        for (const listener of changes) listener(target, result?.req_id, true);
        void drain();
      }
    }
  }

  async function drain() {
    if (active) return;
    while (pending.length) {
      if (!sameLogin()) return;
      const index = pending.findIndex(job => !cleaning.has(job.item.target));
      if (index < 0) return;
      const [job] = pending.splice(index, 1);
      const { file, item, destination, limit } = job;
      if (limit != null && file.size > limit) {
        patch(item, { state: 'error', pct: null, message: friendlyMessage({ error: 'temp_file_too_large' }) });
        continue;
      }
      const controller = new AbortController();
      active = { job, controller };
      try {
        const result = await uploadTempFile(destination, file, (loaded, total) => {
          if (active?.job !== job || controller.signal.aborted || !total) return;
          patch(item, { pct: Math.min(99, Math.round(loaded / total * 100)) });
        }, controller.signal);
        if (active?.job !== job) return;
        if (!controller.signal.aborted) {
          patch(item, { state: 'done', pct: 100 });
          for (const listener of changes) listener(item.target, result.req_id);
        }
      } catch (error) {
        if (active?.job !== job) return;
        if (!controller.signal.aborted) {
          if (failureScope(error) === 'file') patch(item, { state: 'error', pct: null, message: friendlyMessage(error) });
          else stopAffected(item.target, error);
        }
      } finally {
        if (active?.job === job) active = null;
      }
    }
  }

  function enqueue(agent: AgentInfo, files: File[]) {
    if (!sameLogin() || !agent.temp_root_name || !agent.temp_target_id || !files.length) return;
    // Capture the destination before the job waits in the queue.
    const destination = { agentId: agent.id, targetId: agent.temp_target_id };
    const target = uploadTarget(agent);
    if (rejected.has(target)) return;
    const space = MAX_PENDING - pending.length - Number(!!active);
    const batch = files.slice(0, space).map(file => {
      const item: UploadItem = { id: ++nextId, agentId: agent.id, name: file.name, target, state: 'uploading', pct: 0 };
      pending.push({ item, destination, file, limit: agent.temp_max_file_bytes });
      return item;
    });
    if (batch.length < files.length) {
      batch.push({
        id: ++nextId, agentId: agent.id, target, state: 'error', pct: null, name: 'Queue full',
        message: `${files.length - batch.length} files not queued. Retry after uploads finish.`,
      });
    }
    const next = [...rows, ...batch];
    let excess = next.length - MAX_HISTORY;
    publish(next.filter(row => row.state === 'uploading' || excess-- <= 0));
    void drain();
  }

  function cancel(target: string) {
    pending = pending.filter(job => job.item.target !== target);
    const uncertain = active?.job.item.target === target ? active.job.item.id : null;
    if (active?.job.item.target === target) {
      // A stalled transport may never settle, even after abort.
      const { controller } = active;
      active = null;
      controller.abort();
    }
    publish(rows.map(row => row.target === target && row.state === 'uploading'
      ? { ...row, state: 'error', pct: null, message: row.id === uncertain ? 'Stopped · Check the original folder for the final result' : 'Cancelled' } : row));
    for (const listener of changes) listener(target);
    void drain();
  }

  function reset() {
    closed = true;
    pending = [];
    for (const controller of cleaning.values()) controller.abort();
    cleaning.clear();
    cleanups.clear();
    rejected.clear();
    active?.controller.abort();
    active = null;
    publish([]);
  }

  return {
    enqueue, cancel, reset, clean,
    blocked: (target: string) => closed || rejected.has(target),
    cleanup: (target: string) => cleanups.get(target),
    dismissCleanup(target: string) {
      if (!cleaning.has(target) && cleanups.delete(target)) publish([...rows]);
    },
    connect(session: AbortSignal) {
      cookie = readCsrfFromCookie();
      closed = session.aborted;
      session.addEventListener('abort', reset);
      return () => {
        session.removeEventListener('abort', reset);
        reset();
      };
    },
    reconcile(agents: AgentInfo[]) {
      const allowed = new Set(agents.filter(a => a.temp_root_name).map(uploadTarget));
      for (const target of rejected) if (!allowed.has(target)) rejected.delete(target);
      for (const target of cleanups.keys()) {
        if (allowed.has(target)) continue;
        cleaning.get(target)?.abort();
        cleaning.delete(target);
        cleanups.delete(target);
      }
      // Drop every obsolete job before cancel can start the next one.
      pending = pending.filter(job => allowed.has(job.item.target));
      for (const target of new Set(rows.filter(r => r.state === 'uploading').map(r => r.target))) {
        if (!allowed.has(target)) cancel(target);
      }
    },
    dismiss(target: string, agentId?: string) {
      publish(rows.filter(row => (row.target !== target && !(row.agentId === agentId && row.state === 'error')) || row.state === 'uploading'));
    },
    snapshot: () => rows,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onChange(listener: ChangeListener) {
      changes.add(listener);
      return () => { changes.delete(listener); };
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;
