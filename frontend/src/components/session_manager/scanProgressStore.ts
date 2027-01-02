// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox custom scan progress store (not upstream code).
// <FILEBOX_SPECIFIC_CODE>
import { useEffect, useState } from "react";
import type { SessionIndexControl, SessionManagerResponse } from "./api/protocol";
import type { SessionCacheInfo, SessionScanSnapshot, SessionScanState } from "./api/protocol";
import type { SessionIndexStatus } from "./types";
import { useSessionTransport } from "./api/transport";
import type { SessionManagerTransport } from "./api/transport";

export interface ScanProgressState {
  snapshot: SessionScanSnapshot | null;
  cacheInfo: SessionCacheInfo | null;
  indexStatus: SessionIndexStatus | null;
  transportError: string | null;
  actionPending: boolean;
  detailsOpen: boolean;
  /** Bumps when catalog content advances or a scan reaches a terminal state. */
  listRevision: number;
}

const ACTIVE_STATES = new Set<SessionScanState>([
  "preparing",
  "discovering",
  "scanning",
  "indexing",
  "throttled",
  "waiting_storage",
  "cancelling",
]);

const TERMINAL_STATES = new Set<SessionScanState>([
  "completed",
  "partial",
  "cancelled",
  "failed",
]);

export function isActiveScanState(state: SessionScanState | undefined): boolean {
  return state ? ACTIVE_STATES.has(state) : false;
}

/** Percentage only when discovery established a real total. Never fake progress. */
export function scanPercent(snapshot: SessionScanSnapshot | null): number | null {
  if (!snapshot || snapshot.total == null || snapshot.total <= 0) return null;
  return Math.max(0, Math.min(100, (snapshot.processed / snapshot.total) * 100));
}

export function formatEta(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return null;
  const s = Math.round(seconds);
  if (s < 5) return null;
  if (s < 60) return `~${s}s remaining`;
  const m = Math.floor(s / 60);
  if (m < 60) return `~${m}m ${s % 60 ? `${s % 60}s` : ""} remaining`.replace("  ", " ");
  const h = Math.floor(m / 60);
  return `~${h}h ${m % 60}m remaining`;
}

export function formatBytes(bytes: number | undefined): string {
  const value = bytes ?? 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export class ScanProgressController {
  private readonly transport: SessionManagerTransport;
  private state: ScanProgressState = {
    snapshot: null,
    cacheInfo: null,
    indexStatus: null,
    transportError: null,
    actionPending: false,
    detailsOpen: false,
    listRevision: 0,
  };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private abort: AbortController | null = null;
  private disposed = false;
  private lastListBumpAt = Date.now();
  private lastTerminalKey = "";
  private polling = false;
  private rerunAfterCurrent = false;
  private epoch = 0;
  private epochGenerationFloor = 0;
  private cacheInfoFetchedAt = 0;
  private initialStart: Promise<SessionScanSnapshot> | null = null;

  constructor(transport: SessionManagerTransport) {
    this.transport = transport;
  }

  getState = (): ScanProgressState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.disposed = false;
      document.addEventListener("visibilitychange", this.onVisibility);
      void this.tick();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.disposed = true;
        document.removeEventListener("visibilitychange", this.onVisibility);
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.abort?.abort();
        this.abort = null;
        this.polling = false;
      }
    };
  };

  private onVisibility = () => {
    if (this.disposed || this.listeners.size === 0) return;
    if (!document.hidden) void this.tick();
    else this.schedule();
  };

  private patch(partial: Partial<ScanProgressState>) {
    this.state = { ...this.state, ...partial };
    for (const fn of this.listeners) fn();
  }

  private intervalMs(): number {
    if (document.hidden) return 10_000;
    if (isActiveScanState(this.state.snapshot?.state)) return 1_200;
    const idx = this.state.indexStatus;
    if (idx?.running || idx?.state === "indexing" || idx?.state === "throttled") {
      return this.state.detailsOpen ? 1_500 : 3_000;
    }
    if (this.state.snapshot?.state === "paused" || this.state.snapshot?.state === "cancelling") return 4_000;
    return this.state.detailsOpen ? 4_000 : 12_000;
  }

  private schedule(delayMs = this.intervalMs()) {
    if (this.disposed || this.listeners.size === 0) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.tick(); }, delayMs);
  }

  refreshNow(): void {
    if (this.listeners.size === 0) return;
    if (this.polling) {
      this.rerunAfterCurrent = true;
      return;
    }
    void this.tick();
  }

  private applySnapshot(next: SessionScanSnapshot, fromAction = false) {
    const prev = this.state.snapshot;
    // Drop stale poll replies that finished after a newer local action or newer run.
    if (next.generation < (this.epochGenerationFloor ?? 0)) return;
    if (!fromAction && prev && next.generation < prev.generation) return;
    if (!fromAction && prev && next.taskId === prev.taskId && next.generation === prev.generation && next.revision < prev.revision) return;
    const active = isActiveScanState(next.state);
    const terminal = TERMINAL_STATES.has(next.state);
    let listRevision = this.state.listRevision;
    const now = Date.now();
    if (terminal) {
      const key = `${next.taskId}:${next.generation}:${next.state}:${next.revision}:${next.completedAt ?? ""}`;
      if (key !== this.lastTerminalKey) {
        this.lastTerminalKey = key;
        // Joining an already-terminal Agent state on mount/refresh must not bump
        // listRevision and trigger a second full catalog fetch.
        if (prev !== null) listRevision++;
      }
    } else if (
      active &&
      next.revision !== prev?.revision &&
      (next.indexed !== prev?.indexed || next.processed !== prev?.processed) &&
      now - this.lastListBumpAt >= 15_000
    ) {
      this.lastListBumpAt = now;
      listRevision++;
    }
    const snapshotChanged = JSON.stringify(prev) !== JSON.stringify(next);
    if (snapshotChanged || listRevision !== this.state.listRevision) {
      this.patch({ snapshot: next, listRevision });
    }
    if (fromAction) this.schedule(active ? 600 : this.intervalMs());
  }

  private async tick() {
    if (this.disposed || this.listeners.size === 0 || this.polling) return;
    if (document.hidden) {
      this.schedule(10_000);
      return;
    }
    this.polling = true;
    this.rerunAfterCurrent = false;
    const controller = new AbortController();
    this.abort = controller;
    const tickEpoch = this.epoch;
    try {
      const prevState = this.state.snapshot?.state;
      const statusRes = await this.transport.send({ type: "get_session_scan_status" }, controller.signal);
      if (controller.signal.aborted || this.disposed || tickEpoch !== this.epoch) return;
      if (statusRes.type === "session_scan") {
        this.applySnapshot(statusRes.status);
      }
      const nextState = this.state.snapshot?.state;
      const enteredTerminal = Boolean(
        nextState && TERMINAL_STATES.has(nextState) && prevState !== undefined && !TERMINAL_STATES.has(prevState),
      );
      const cacheStale = !this.state.cacheInfo || Date.now() - this.cacheInfoFetchedAt > 60_000;
      let ftsWanted = this.state.detailsOpen || Boolean(this.state.cacheInfo?.ftsEnabled);
      if (this.state.detailsOpen || enteredTerminal || cacheStale) {
        const cacheRes = await this.transport.send({ type: "get_session_cache_info" }, controller.signal);
        if (controller.signal.aborted || this.disposed || tickEpoch !== this.epoch) return;
        if (cacheRes.type === "cache_info") {
          this.cacheInfoFetchedAt = Date.now();
          this.patch({ cacheInfo: cacheRes.info });
          ftsWanted = this.state.detailsOpen || cacheRes.info.ftsEnabled;
        }
      }
      if (ftsWanted) {
        const idxRes = await this.transport.send({ type: "get_session_index_status" }, controller.signal);
        if (controller.signal.aborted || this.disposed || tickEpoch !== this.epoch) return;
        if (idxRes.type === "index_status") {
          this.patch({ indexStatus: idxRes.status });
        }
      }
      if (this.state.transportError !== null) {
        this.patch({ transportError: null });
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.disposed && tickEpoch === this.epoch) {
        this.patch({ transportError: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      const ownsCurrent = this.abort === controller;
      if (ownsCurrent) {
        this.abort = null;
        this.polling = false;
      }
      if (ownsCurrent && !this.disposed && this.listeners.size > 0) {
        const rerun = this.rerunAfterCurrent;
        this.rerunAfterCurrent = false;
        this.schedule(rerun ? 0 : this.intervalMs());
      }
    }
  }

  private async runAction(fn: () => Promise<SessionManagerResponse>, resetsEpoch = false): Promise<boolean> {
    if (this.state.actionPending) return false;
    if (resetsEpoch) {
      this.epoch++;
      if (this.abort) {
        this.abort.abort();
        this.abort = null;
        this.polling = false;
      }
    }
    const runEpoch = this.epoch;
    this.patch({ actionPending: true });
    try {
      const res = await fn();
      if (runEpoch !== this.epoch) return false;
      if (res.type === "session_scan") this.applySnapshot(res.status, true);
      else if (res.type === "index_status") this.patch({ indexStatus: res.status });
      this.refreshNow();
      return true;
    } catch (error) {
      if (runEpoch === this.epoch) {
        this.patch({ transportError: error instanceof Error ? error.message : String(error) });
      }
      return false;
    } finally {
      if (runEpoch === this.epoch) this.patch({ actionPending: false });
    }
  }

  /** Join (or start once when the Agent is idle) the shared Agent scan. Never restarts on browser refresh. */
  ensureInitialScan(): Promise<SessionScanSnapshot> {
    if (!this.initialStart) {
      const runEpoch = this.epoch;
      const startIfIdle = (status: SessionScanSnapshot): Promise<SessionScanSnapshot> => {
        // Browser refreshes and additional tabs create a fresh controller, while the
        // Agent keeps its scan state. Only kick off a scan when the Agent is still idle;
        // explicit Refresh / Retry / Rebuild buttons call start() directly.
        if (status.state !== "idle") {
          if (runEpoch === this.epoch) {
            this.applySnapshot(status, true);
            this.refreshNow();
          }
          return Promise.resolve(status);
        }
        return this.transport
          .send({ type: "start_session_scan", force: false })
          .then((res) => {
            if (res.type !== "session_scan") throw new Error("Unexpected start_session_scan response");
            if (runEpoch === this.epoch) {
              this.applySnapshot(res.status, true);
              this.refreshNow();
            }
            return res.status;
          });
      };
      const existing = this.state.snapshot;
      const check = existing && existing.state !== "idle"
        ? Promise.resolve(existing)
        : this.transport.send({ type: "get_session_scan_status" }).then((res) => {
            if (res.type !== "session_scan") throw new Error("Unexpected get_session_scan_status response");
            return res.status;
          });
      this.initialStart = check
        .then(startIfIdle)
        .catch((error) => {
          this.initialStart = null;
          throw error;
        });
    }
    return this.initialStart;
  }

  start(force = false) {
    this.initialStart = null;
    return this.runAction(async () => {
      const res = await this.transport.send({ type: "start_session_scan", force });
      if (res.type === "session_scan") this.epochGenerationFloor = Math.max(this.epochGenerationFloor, res.status.generation);
      return res;
    }, true);
  }

  pause() {
    return this.runAction(() => this.transport.send({ type: "pause_session_scan" }));
  }

  resume() {
    return this.runAction(() => this.transport.send({ type: "resume_session_scan" }));
  }

  cancel() {
    return this.runAction(() => this.transport.send({ type: "cancel_session_scan" }));
  }

  retryProvider(providerId: string) {
    return this.runAction(() => this.transport.send({ type: "retry_session_provider", providerId }));
  }

  skipProvider(providerId: string) {
    return this.runAction(() => this.transport.send({ type: "skip_session_provider", providerId }));
  }

  controlIndex(action: SessionIndexControl) {
    return this.runAction(() => this.transport.send({ type: "control_session_index", action }));
  }

  rebuildIndex() {
    return this.runAction(async () => {
      const scan = await this.transport.send({ type: "start_session_scan", force: true });
      if (scan.type === "session_scan") this.epochGenerationFloor = Math.max(this.epochGenerationFloor, scan.status.generation);
      const idxRes = await this.transport.send({ type: "sync_session_index", enable: true });
      if (idxRes.type === "index_status") this.patch({ indexStatus: idxRes.status });
      return scan;
    }, true);
  }

  clearCache() {
    return this.runAction(async () => {
      const res = await this.transport.send({ type: "clear_session_cache" });
      if (res.type === "error") throw new Error(res.message);
      this.initialStart = null;
      this.cacheInfoFetchedAt = 0;
      this.lastTerminalKey = "";
      this.patch({
        snapshot: null,
        cacheInfo: null,
        indexStatus: null,
        listRevision: this.state.listRevision + 1,
      });
      // Immediately re-run a non-forced incremental scan to repopulate the empty cache.
      const scan = await this.transport.send({ type: "start_session_scan", force: false });
      if (scan.type === "session_scan") this.epochGenerationFloor = Math.max(this.epochGenerationFloor, scan.status.generation);
      return scan.type === "session_scan" ? scan : res;
    }, true);
  }

  setDetailsOpen(open: boolean) {
    if (this.state.detailsOpen !== open) this.patch({ detailsOpen: open });
    if (open) this.refreshNow();
  }
}

const controllers = new WeakMap<SessionManagerTransport, ScanProgressController>();

export function getScanProgressController(transport: SessionManagerTransport): ScanProgressController {
  let controller = controllers.get(transport);
  if (!controller) {
    controller = new ScanProgressController(transport);
    controllers.set(transport, controller);
  }
  return controller;
}

export function useScanProgressController(): ScanProgressController {
  return getScanProgressController(useSessionTransport());
}

export function useScanProgressState(controller: ScanProgressController): ScanProgressState {
  const [state, setState] = useState(controller.getState);
  useEffect(() => {
    setState(controller.getState());
    return controller.subscribe(() => setState(controller.getState()));
  }, [controller]);
  return state;
}
// </FILEBOX_SPECIFIC_CODE>
