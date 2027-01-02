// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); session list and settings queries.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
import { useEffect, useLayoutEffect, useRef } from "react";
import { useQuery, useQueryClient } from "../queryRuntime";
import { useSessionsApi } from "../api/sessions";
import { useSessionTransport } from "../api/transport";
import type { SessionMeta } from "../types";
import { getSessionKey } from "../utils";
import { getScanProgressController } from "../scanProgressStore";
import type { SessionScanSnapshot } from "../api/protocol";
export { useSettingsQuery } from "./useSettings";
export const piKeys = { sessionDiscovery: ["sessionManager", "piSessionDiscovery"] as const };

const FIRST_PAGE_LIMIT = 200;
const PAGE_LIMIT = 500;
const MAX_CATALOG_ITEMS = 10_000;

function sameSession(a: SessionMeta, b: SessionMeta): boolean {
  return a.providerId === b.providerId && a.sessionId === b.sessionId &&
    a.title === b.title && a.summary === b.summary && a.projectDir === b.projectDir &&
    a.createdAt === b.createdAt && a.lastActiveAt === b.lastActiveAt &&
    a.sourcePath === b.sourcePath && a.resumeCommand === b.resumeCommand;
}

/** Preserve item identity for unchanged rows and never emit duplicate keys. */
export function mergeStableSessions(prev: SessionMeta[] | undefined, next: SessionMeta[]): SessionMeta[] {
  const prevByKey = new Map<string, SessionMeta>();
  for (const item of prev ?? []) prevByKey.set(getSessionKey(item), item);
  const out: SessionMeta[] = [];
  const seen = new Set<string>();
  for (const item of next) {
    const key = getSessionKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const old = prevByKey.get(key);
    out.push(old && sameSession(old, item) ? old : item);
  }
  return out;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const timer = window.setTimeout(done, ms);
  function done() {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", done);
    resolve();
  }
  signal?.addEventListener("abort", done, { once: true });
});

export function useSessionsQuery(options?: { defer?: boolean; deferRef?: { readonly current: boolean } }) {
  const sessionsApi = useSessionsApi();
  const transport = useSessionTransport();
  const queryClient = useQueryClient();
  const supportsScanTasks = sessionsApi.supportsScanTasks;
  const prevListRevision = useRef<number | null>(null);
  const pendingRefresh = useRef(false);
  const internalDeferRef = useRef(Boolean(options?.defer ?? options?.deferRef?.current));
  useLayoutEffect(() => {
    internalDeferRef.current = Boolean(options?.defer ?? options?.deferRef?.current);
  });

  useEffect(() => {
    if (!supportsScanTasks) return;
    const controller = getScanProgressController(transport);
    prevListRevision.current = controller.getState().listRevision;
    return controller.subscribe(() => {
      const next = controller.getState().listRevision;
      if (next !== prevListRevision.current) {
        prevListRevision.current = next;
        // While a session is open, do not reshuffle or replace the underlying
        // list; merge once when the reader closes instead (plan 12.1 / 12.2).
        if (internalDeferRef.current || options?.deferRef?.current) {
          pendingRefresh.current = true;
          return;
        }
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      }
    });
  }, [queryClient, supportsScanTasks, transport]);

  // Runs after every render; flushes deferred scan merges once the reader closes.
  useEffect(() => {
    if (internalDeferRef.current || options?.deferRef?.current || !pendingRefresh.current) return;
    pendingRefresh.current = false;
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
  });

  return useQuery({
    queryKey: ["sessions"],
    queryFn: async ({ signal }) => {
      if (!supportsScanTasks) return sessionsApi.list(signal);

      // 1. Cached first page straight from the Agent's in-memory catalog mirror.
      const first = await sessionsApi.listPage({ offset: 0, limit: FIRST_PAGE_LIMIT }, signal);

      // 2. Join the shared Agent-side scan task (one task reused across browsers).
      const controller = getScanProgressController(transport);
      let started: SessionScanSnapshot | null = null;
      try {
        // Joined once per mounted view (shared on the Agent across browsers);
        // background list invalidations must never spawn another full scan.
        started = await controller.ensureInitialScan();
      } catch {
        // A failed scan trigger never invalidates cached catalog rows.
      }

      let page = first;
      const items = [...first.sessions];
      // New catalog on a fresh machine: give active discovery a brief window so
      // initial render does not flash an empty state before the first batch lands.
      if (items.length === 0 && started && (started.state === "scanning" || started.state === "discovering" || started.state === "preparing")) {
        for (let attempt = 0; attempt < 3 && items.length === 0 && !signal?.aborted; attempt++) {
          await sleep(600, signal);
          if (signal?.aborted) break;
          page = await sessionsApi.listPage({ offset: 0, limit: FIRST_PAGE_LIMIT }, signal);
          items.push(...page.sessions);
        }
      }

      // Emit the first page immediately so first paint takes one list round trip
      // even on catalogs with many pages; mergeStableSessions preserves identity.
      if (page.hasMore) {
        queryClient.setQueryData<SessionMeta[]>(["sessions"], (prev) => mergeStableSessions(prev, items));
      }
      let nextOffset = page.nextOffset;
      let hasMore = page.hasMore;
      let generation = page.generation;
      let restartedForGeneration = false;
      const visited = new Set<number>();
      while (hasMore && items.length < MAX_CATALOG_ITEMS && !signal?.aborted) {
        if (visited.has(nextOffset)) break;
        visited.add(nextOffset);
        const nextPage = await sessionsApi.listPage({ offset: nextOffset, limit: PAGE_LIMIT }, signal);
        if (nextPage.generation !== generation) {
          // Catalog generation advanced mid-pagination: offset pages would stitch
          // rows from two different snapshots. Restart once from offset 0.
          if (restartedForGeneration) break;
          restartedForGeneration = true;
          const fresh = await sessionsApi.listPage({ offset: 0, limit: FIRST_PAGE_LIMIT }, signal);
          items.length = 0;
          items.push(...fresh.sessions);
          generation = fresh.generation;
          nextOffset = fresh.nextOffset;
          hasMore = fresh.hasMore;
          visited.clear();
          continue;
        }
        items.push(...nextPage.sessions);
        if (nextPage.nextOffset <= nextOffset && nextPage.hasMore) break;
        nextOffset = nextPage.nextOffset;
        hasMore = nextPage.hasMore;
      }
      const prev = queryClient.getQueryData<SessionMeta[]>(["sessions"]);
      return mergeStableSessions(prev, items);
    },
    staleTime: supportsScanTasks ? 30_000 : 60_000,
  });
}

// Deleted useDeleteSessionMutation and its local refusal stub (read-only filebox).
// </FILEBOX_SPECIFIC_CODE>
