// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox custom tests for scan progress and pagination (not upstream).
// <FILEBOX_SPECIFIC_CODE>
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionMeta } from "./types";
import type { SessionManagerRequest, SessionScanSnapshot } from "./api/protocol";
import { SessionManagerTransportProvider, type SessionManagerTransport } from "./api/transport";
import { formatEta, getScanProgressController, scanPercent } from "./scanProgressStore";
import { ScanProgress } from "./ScanProgress";
import { useSessionsQuery } from "./compat/query";
import { useSessionContentSearch } from "./hooks/useSessionContentSearch";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); });

function makeSnapshot(overrides: Partial<SessionScanSnapshot> = {}): SessionScanSnapshot {
  return {
    taskId: "task-1",
    generation: 1,
    revision: 1,
    phase: "metadata",
    state: "scanning",
    discovered: 20,
    total: null,
    processed: 10,
    indexed: 10,
    unchanged: 0,
    skipped: 0,
    failed: 0,
    indexedMessages: 0,
    currentProvider: "codex",
    providers: [
      { providerId: "codex", status: "scanning", discovered: 20, processed: 10, total: null },
    ],
    startedAt: Date.now() - 5000,
    lastProgressAt: Date.now(),
    completedAt: null,
    estimatedRemainingSecs: null,
    ratePerSec: null,
    throttleReason: null,
    indexBytes: 0,
    error: null,
    cacheState: "cached_unverified",
    cacheUpdatedAt: null,
    parseVersion: 40067,
    noProgressMs: 100,
    lingeringWorkers: 0,
    ...overrides,
  };
}

function meta(i: number): SessionMeta {
  return {
    providerId: "codex",
    sessionId: `s-${i}`,
    title: `Session ${i}`,
    summary: `Summary ${i}`,
    projectDir: "/proj",
    lastActiveAt: 1000 + i,
    sourcePath: `/tmp/codex/${i}.jsonl`,
  };
}

it("never fabricates a percentage or ETA when total is unknown", () => {
  expect(scanPercent(null)).toBeNull();
  expect(scanPercent(makeSnapshot({ total: null }))).toBeNull();
  expect(scanPercent(makeSnapshot({ total: 0 }))).toBeNull();
  expect(scanPercent(makeSnapshot({ total: 50, processed: 10 }))).toBe(20);
  expect(formatEta(null)).toBeNull();
  expect(formatEta(1)).toBeNull();
  expect(formatEta(45)).toBe("~45s remaining");
});

it("deduplicates initial scan start when idle and applies cancel feedback immediately", async () => {
  const requests: SessionManagerRequest[] = [];
  let scanState: SessionScanSnapshot["state"] = "idle";
  const transport: SessionManagerTransport = {
    send: async (req) => {
      requests.push(req);
      if (req.type === "start_session_scan") {
        scanState = "scanning";
        return { type: "session_scan", status: makeSnapshot({ state: "scanning" }) };
      }
      if (req.type === "cancel_session_scan") {
        scanState = "cancelling";
        return { type: "session_scan", status: makeSnapshot({ state: "cancelling", revision: 2 }) };
      }
      if (req.type === "get_session_scan_status") return { type: "session_scan", status: makeSnapshot({ state: scanState }) };
      if (req.type === "get_session_cache_info") {
        return {
          type: "cache_info",
          info: {
            catalogBytes: 1024, indexBytes: 2048, catalogSessions: 10, indexedSources: 0,
            lastUpdatedAt: null, catalogStorage: "local", cacheDir: "/tmp/cache",
            networkFilesystem: false, storageWarning: null, scanEnabled: true, ftsEnabled: false,
          },
        };
      }
      return { type: "ack" };
    },
  };
  const controller = getScanProgressController(transport);
  const unsub = controller.subscribe(() => {});
  await act(async () => {
    const [a, b] = await Promise.all([controller.ensureInitialScan(), controller.ensureInitialScan()]);
    expect(a.state).toBe("scanning");
    expect(b.state).toBe("scanning");
    expect(requests.filter((r) => r.type === "start_session_scan")).toHaveLength(1);
    await controller.cancel();
  });
  expect(controller.getState().snapshot?.state).toBe("cancelling");
  unsub();
});

it("fetches paginated catalog pages (200 then 500) and refreshes without respawning scans or dropping item identity", async () => {
  const all = Array.from({ length: 520 }, (_, i) => meta(i));
  const requests: SessionManagerRequest[] = [];
  let scanRuns = 0;
  const transport: SessionManagerTransport = {
    supportsScanTasks: true,
    send: async (req) => {
      requests.push(req);
      if (req.type === "start_session_scan") {
        scanRuns++;
        return { type: "session_scan", status: makeSnapshot({ state: "scanning" }) };
      }
      if (req.type === "list_session_page") {
        const offset = req.offset ?? 0;
        const limit = req.limit ?? 100;
        const slice = all.slice(offset, offset + limit);
        return {
          type: "session_page",
          page: {
            sessions: slice,
            nextOffset: offset + slice.length,
            total: all.length,
            hasMore: offset + slice.length < all.length,
            generation: 1,
            revision: 1,
            cacheState: "cached_unverified",
            cacheUpdatedAt: null,
          },
        };
      }
      if (req.type === "get_session_scan_status") {
        return { type: "session_scan", status: makeSnapshot({ state: "completed", total: 520, processed: 520, revision: 9 }) };
      }
      return { type: "ack" };
    },
  };

  const snapshots: SessionMeta[][] = [];
  let rerenderTick!: () => void;
  function Probe() {
    const q = useSessionsQuery();
    snapshots.push(q.data ?? []);
    const [, setN] = useState(0);
    rerenderTick = () => setN((n) => n + 1);
    return <div>{q.data?.length ?? -1}</div>;
  }
  const el = document.createElement("div");
  const root = createRoot(el);
  await act(async () => {
    root.render(
      <SessionManagerTransportProvider transport={transport}>
        <Probe />
      </SessionManagerTransportProvider>,
    );
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(el.textContent).toBe("520");
  const pageCalls = requests.filter((r) => r.type === "list_session_page");
  expect(pageCalls[0]).toMatchObject({ limit: 200, offset: 0 });
  expect(pageCalls[1]).toMatchObject({ limit: 500, offset: 200 });
  // Agent already reported completed, so mounting/refreshing must not respawn a scan
  // or trigger a second full pagination pass via listRevision.
  expect(scanRuns).toBe(0);
  expect(pageCalls).toHaveLength(2);

  const latest = snapshots[snapshots.length - 1];
  expect(latest).toHaveLength(520);
  await act(async () => {
    rerenderTick();
    await Promise.resolve();
  });
  expect(requests.filter((r) => r.type === "start_session_scan")).toHaveLength(0);
  expect(snapshots[snapshots.length - 1][0]).toBe(latest[0]);
  act(() => root.unmount());
});

it("ScanProgress renders partial warnings and real counts without re-rendering siblings on ticks", async () => {
  let snap = makeSnapshot({ total: null, processed: 12, discovered: 40, revision: 1 });
  const transport: SessionManagerTransport = {
    supportsScanTasks: true,
    send: async (req) => {
      if (req.type === "get_session_scan_status") return { type: "session_scan", status: snap };
      if (req.type === "get_session_cache_info") {
        return {
          type: "cache_info",
          info: {
            catalogBytes: 1024 * 1024, indexBytes: 0, catalogSessions: 12, indexedSources: 0,
            lastUpdatedAt: null, catalogStorage: "local", cacheDir: "/tmp/cache",
            networkFilesystem: false, storageWarning: null, scanEnabled: true, ftsEnabled: false,
          },
        };
      }
      return { type: "ack" };
    },
  };
  let siblingRenders = 0;
  function Sibling() {
    siblingRenders++;
    return <div data-testid="sibling">Reader body</div>;
  }
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(
      <SessionManagerTransportProvider transport={transport}>
        <Sibling />
        <ScanProgress compact readerOpen={false} />
      </SessionManagerTransportProvider>,
    );
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(el.textContent).toContain("12 processed");
  expect(el.textContent).not.toContain("%");
  expect(siblingRenders).toBe(1);

  snap = makeSnapshot({ state: "partial", total: 40, processed: 35, failed: 1, revision: 5 });
  await act(async () => {
    getScanProgressController(transport).refreshNow();
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(el.textContent).toContain("Completed with warnings");
  const detailsBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Details");
  expect(detailsBtn).toBeTruthy();
  await act(async () => {
    detailsBtn?.click();
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(el.textContent).toContain("Completed with warnings");
  expect(el.querySelector("[role='dialog']")).not.toBeNull();
  expect(siblingRenders).toBe(1);

  act(() => root.unmount());
  el.remove();
});

it("recovers polling after last listener unsubscribes while a poll is still in flight", async () => {
  const pending: Array<(s: SessionScanSnapshot) => void> = [];
  let calls = 0;
  const transport: SessionManagerTransport = {
    send: async (req) => {
      if (req.type === "get_session_scan_status") {
        calls++;
        if (calls === 1) {
          return new Promise((resolve) => {
            pending.push((snap) => resolve({ type: "session_scan", status: snap }));
          });
        }
        return { type: "session_scan", status: makeSnapshot({ state: "completed", revision: 7 }) };
      }
      if (req.type === "get_session_cache_info") {
        return {
          type: "cache_info",
          info: {
            catalogBytes: 1, indexBytes: 0, catalogSessions: 1, indexedSources: 0,
            lastUpdatedAt: null, catalogStorage: "local", cacheDir: "/tmp/cache",
            networkFilesystem: false, storageWarning: null, scanEnabled: true, ftsEnabled: false,
          },
        };
      }
      return { type: "ack" };
    },
  };
  const controller = getScanProgressController(transport);
  const unsub1 = controller.subscribe(() => {});
  expect(calls).toBe(1);

  // Drop last listener while poll #1 is still in flight; immediately re-subscribe.
  unsub1();
  const seen: string[] = [];
  const unsub2 = controller.subscribe(() => { seen.push(controller.getState().snapshot?.state ?? ""); });
  expect(calls).toBe(2);
  await act(async () => {
    pending[0]?.(makeSnapshot({ state: "scanning", revision: 2 }));
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(controller.getState().snapshot?.state).toBe("completed");
  expect(seen.length).toBeGreaterThan(0);
  unsub2();
});

it("clearCache ignores stale pre-clear poll replies and starts a fresh incremental scan", async () => {
  let releasePoll!: (snap: SessionScanSnapshot) => void;
  let statusCalls = 0;
  const starts: boolean[] = [];
  let cleared = false;
  const transport: SessionManagerTransport = {
    send: async (req) => {
      if (req.type === "get_session_scan_status") {
        statusCalls++;
        if (statusCalls === 1 && !cleared) {
          return new Promise((resolve) => {
            releasePoll = (snap) => resolve({ type: "session_scan", status: snap });
          });
        }
        return { type: "session_scan", status: makeSnapshot({ taskId: "after", generation: 9, state: "scanning" }) };
      }
      if (req.type === "clear_session_cache") { cleared = true; return { type: "ack" }; }
      if (req.type === "start_session_scan") {
        starts.push(Boolean(req.force));
        return { type: "session_scan", status: makeSnapshot({ taskId: "after", generation: 9, state: "scanning" }) };
      }
      if (req.type === "get_session_cache_info") {
        return {
          type: "cache_info",
          info: {
            catalogBytes: 0, indexBytes: 0, catalogSessions: 0, indexedSources: 0,
            lastUpdatedAt: null, catalogStorage: "local", cacheDir: "/tmp/cache",
            networkFilesystem: false, storageWarning: null, scanEnabled: true, ftsEnabled: true,
          },
        };
      }
      return { type: "ack" };
    },
  };
  const controller = getScanProgressController(transport);
  const revBefore = controller.getState().listRevision;
  const unsub = controller.subscribe(() => {});
  await act(async () => {
    await controller.clearCache();
    releasePoll(makeSnapshot({ taskId: "before", generation: 1, state: "completed", revision: 99 }));
    await new Promise((r) => setTimeout(r, 20));
  });
  const st = controller.getState();
  expect(st.snapshot?.taskId).not.toBe("before");
  expect(st.snapshot?.generation ?? 0).toBeGreaterThanOrEqual(9);
  expect(starts.length).toBeGreaterThanOrEqual(1);
  expect(starts.every((f) => !f)).toBe(true);
  expect(st.listRevision).toBeGreaterThan(revBefore);
  unsub();
});

it("rebuildIndex triggers content index sync even before cacheInfo is known", async () => {
  const types: string[] = [];
  const transport: SessionManagerTransport = {
    send: async (req) => {
      types.push(req.type);
      if (req.type === "start_session_scan") return { type: "session_scan", status: makeSnapshot({ generation: 4 }) };
      if (req.type === "sync_session_index") return { type: "index_status", status: { running: true, processed: 0, total: 10, state: "indexing" } };
      return { type: "ack" };
    },
  };
  const controller = getScanProgressController(transport);
  expect(controller.getState().cacheInfo).toBeNull();
  await act(async () => { await controller.rebuildIndex(); });
  expect(types).toContain("start_session_scan");
  expect(types).toContain("sync_session_index");
});

it("ScanProgress shows transport errors in compact strip, aligns narrow grid headers, and hides green check for empty cache", async () => {
  let fail = false;
  const transport: SessionManagerTransport = {
    send: async (req) => {
      if (req.type === "get_session_scan_status") {
        if (fail) throw new Error("network offline");
        return { type: "session_scan", status: makeSnapshot({ state: "completed", cacheState: "empty" }) };
      }
      throw new Error("offline");
    },
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(
      <SessionManagerTransportProvider transport={transport}>
        <ScanProgress compact readerOpen={false} />
      </SessionManagerTransportProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(el.textContent).toContain("Session catalog is empty");
  fail = true;
  await act(async () => {
    getScanProgressController(transport).refreshNow();
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(el.querySelector("[data-testid='scan-progress-compact']")?.textContent).toContain("network offline");

  fail = false;
  await act(async () => {
    getScanProgressController(transport).refreshNow();
    await new Promise((r) => setTimeout(r, 20));
  });
  const detailsBtn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Details");
  await act(async () => { detailsBtn?.click(); });
  const dialog = el.querySelector("[role='dialog']");
  expect(dialog).not.toBeNull();
  const grids = Array.from(dialog?.querySelectorAll("div") ?? []).filter((d) => d.style.display === "grid" && d.style.gridTemplateColumns.includes("minmax"));
  expect(grids.length).toBeGreaterThanOrEqual(2);
  expect(grids[0].style.gridTemplateColumns).toBe(grids[1].style.gridTemplateColumns);
  expect(dialog?.textContent).toContain("Found");
  act(() => root.unmount());
  el.remove();
});

it("useSessionContentSearch never auto-syncs on mount or list changes, only on explicit retry", async () => {
  const requests: SessionManagerRequest[] = [];
  const transport: SessionManagerTransport = {
    send: async (req) => {
      requests.push(req);
      if (req.type === "control_session_index") {
        return { type: "index_status", status: { running: false, processed: 3, total: 10, state: req.action === "cancel" ? "cancelled" : "indexing" } };
      }
      if (req.type === "sync_session_index") {
        return { type: "index_status", status: { running: true, processed: 1, total: 10, state: "indexing" } };
      }
      if (req.type === "search_session_content") return { type: "search_result", result: { hits: [], status: { running: false, processed: 0, total: 0 } } };
      return { type: "ack" };
    },
    subscribeIndexStatus: () => () => undefined,
  };
  let api!: ReturnType<typeof useSessionContentSearch>;
  function Probe({ version }: { version: number }) {
    api = useSessionContentSearch({ query: "hi", enabled: true, listIsSuccess: true, listUpdatedAt: version, providerIds: ["codex"] });
    return <div>{api.status?.state}</div>;
  }
  const el = document.createElement("div");
  const root = createRoot(el);
  const syncCalls = () => requests.filter((r) => r.type === "sync_session_index");
  await act(async () => {
    root.render(
      <SessionManagerTransportProvider transport={transport}>
        <Probe version={1} />
      </SessionManagerTransportProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(syncCalls()).toHaveLength(0);
  await act(async () => {
    await api.controlIndex("cancel");
  });
  expect(api.status?.state).toBe("cancelled");
  // Mounting, cancelling and refreshing the list version never touch SQLite FTS sync.
  await act(async () => {
    root.render(
      <SessionManagerTransportProvider transport={transport}>
        <Probe version={2} />
      </SessionManagerTransportProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(syncCalls()).toHaveLength(0);
  // Explicit user retry is the only hook action that triggers a sync.
  await act(async () => {
    api.retry();
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(syncCalls()).toHaveLength(1);
  expect(syncCalls()[0]).toMatchObject({ type: "sync_session_index", enable: true });
  act(() => root.unmount());
});

// </FILEBOX_SPECIFIC_CODE>
