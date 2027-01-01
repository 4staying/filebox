// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); lightweight React query/mutation runtime replacing TanStack Query.
// Filebox custom module replacing a cc-switch-only dependency (no Tauri/Radix/TanStack/lucide).
// <FILEBOX_SPECIFIC_CODE>
import { createContext, useContext, useCallback, useEffect, useRef, useState } from "react";

type Key = readonly unknown[];

interface Entry<T = unknown> {
  key: Key;
  data?: T;
  error: unknown;
  updatedAt: number;
  fetching: boolean;
  promise?: Promise<T>;
  refreshPending?: boolean;
  queryFn?: (ctx: { signal: AbortSignal }) => Promise<T>;
  controller?: AbortController;
  listeners: Set<() => void>;
}

function hashKey(key: Key): string {
  return JSON.stringify(key);
}

function partialMatch(stored: unknown, filter: unknown): boolean {
  if (filter === undefined) return true;
  if (Array.isArray(filter)) {
    if (!Array.isArray(stored) || stored.length < filter.length) return false;
    return filter.every((item, idx) => partialMatch(stored[idx], item));
  }
  if (filter !== null && typeof filter === "object") {
    if (stored === null || typeof stored !== "object") return false;
    return Object.entries(filter as Record<string, unknown>).every(([k, v]) =>
      partialMatch((stored as Record<string, unknown>)[k], v)
    );
  }
  return Object.is(stored, filter);
}

export class LocalQueryClient {
  private entries = new Map<string, Entry>();
  private mutationCounts = new Map<string, number>();
  private mutationListeners = new Set<() => void>();

  getOrCreate<T>(key: Key): Entry<T> {
    const hash = hashKey(key);
    let entry = this.entries.get(hash) as Entry<T> | undefined;
    if (!entry) {
      entry = { key, data: undefined, error: undefined, updatedAt: 0, fetching: false, listeners: new Set() };
      this.entries.set(hash, entry);
    }
    return entry;
  }

  // Keep only completed, recently viewed transcripts. Search keys are
  // short-lived and must never be replayed on every index progress event.
  release(entry: Entry) {
    if (entry.listeners.size) return;
    entry.controller?.abort();
    entry.controller = undefined;
    entry.promise = undefined;
    entry.queryFn = undefined;
    entry.refreshPending = false;
    entry.fetching = false;
    const kind = entry.key[0];
    if (kind === "sessionContentSearch") {
      this.entries.delete(hashKey(entry.key));
    } else if (kind === "sessionTranscript") {
      const unused = [...this.entries.values()]
        .filter((e) => e.key[0] === kind && !e.listeners.size)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      let bytes = 0;
      for (const [index, item] of unused.entries()) {
        const data = item.data as { done?: boolean; payloadBytes?: number } | undefined;
        if (!data?.done || index >= 4 || (bytes += data.payloadBytes ?? 0) > 32 * 1024 * 1024) {
          this.entries.delete(hashKey(item.key));
        }
      }
    }
  }

  notify(entry: Entry) {
    for (const fn of entry.listeners) fn();
  }

  getQueryData<T = unknown>(key: Key): T | undefined {
    return this.entries.get(hashKey(key))?.data as T | undefined;
  }

  setQueryData<T = unknown>(key: Key, updater: T | undefined | ((prev: T | undefined) => T | undefined)): void {
    const entry = this.getOrCreate<T>(key);
    entry.data = typeof updater === "function"
      ? (updater as (prev: T | undefined) => T | undefined)(entry.data)
      : updater;
    entry.updatedAt = Date.now();
    entry.error = undefined;
    this.notify(entry);
  }

  run<T>(entry: Entry<T>, fn: (ctx: { signal: AbortSignal }) => Promise<T>, force = false): Promise<T> {
    entry.queryFn = fn;
    if (entry.promise && !force) return entry.promise;
    entry.controller?.abort();
    entry.refreshPending = false;
    const controller = new AbortController();
    entry.controller = controller;
    entry.fetching = true;
    this.notify(entry);
    const promise = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return fn({ signal: controller.signal });
      })
      .then(
        (data) => {
          controller.signal.throwIfAborted();
          entry.data = data;
          entry.error = undefined;
          entry.updatedAt = Date.now();
          return data;
        },
        (error) => {
          if (!controller.signal.aborted) entry.error = error;
          throw error;
        }
      )
      .finally(() => {
        if (entry.controller !== controller) return;
        entry.controller = undefined;
        entry.promise = undefined;
        entry.fetching = false;
        if (entry.refreshPending && entry.queryFn && entry.listeners.size) {
          void this.run(entry, entry.queryFn).catch(() => undefined);
        } else {
          this.notify(entry);
        }
      });
    entry.promise = promise;
    return promise;
  }

  invalidateQueries(filters?: { queryKey?: Key }): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    for (const entry of this.entries.values()) {
      if (!filters?.queryKey || partialMatch(entry.key, filters.queryKey)) {
        entry.updatedAt = 0;
        if (entry.queryFn && entry.listeners.size) {
          // Coalesce progress ticks during a slow search. Cancelling and
          // restarting every second can starve it on a high-latency link.
          if (entry.promise) entry.refreshPending = true;
          tasks.push(this.run(entry, entry.queryFn).catch(() => undefined));
        } else {
          this.notify(entry);
        }
      }
    }
    return Promise.all(tasks).then(() => undefined);
  }

  removeQueries(filters?: { queryKey?: Key }): void {
    for (const [hash, entry] of Array.from(this.entries.entries())) {
      if (!filters?.queryKey || partialMatch(entry.key, filters.queryKey)) {
        entry.controller?.abort();
        this.entries.delete(hash);
        for (const fn of entry.listeners) fn();
      }
    }
  }

  beginMutation(key?: Key): void {
    if (!key) return;
    const h = hashKey(key);
    this.mutationCounts.set(h, (this.mutationCounts.get(h) ?? 0) + 1);
    for (const fn of this.mutationListeners) fn();
  }

  endMutation(key?: Key): void {
    if (!key) return;
    const h = hashKey(key);
    this.mutationCounts.set(h, Math.max(0, (this.mutationCounts.get(h) ?? 1) - 1));
    for (const fn of this.mutationListeners) fn();
  }

  isMutating(filters?: { mutationKey?: Key }): number {
    if (!filters?.mutationKey) {
      let sum = 0;
      for (const count of this.mutationCounts.values()) sum += count;
      return sum;
    }
    let sum = 0;
    for (const [hash, count] of this.mutationCounts.entries()) {
      if (hash === hashKey(filters.mutationKey)) sum += count;
    }
    return sum;
  }

  subscribeMutations(fn: () => void): () => void {
    this.mutationListeners.add(fn);
    return () => { this.mutationListeners.delete(fn); };
  }
}

export const QueryContext = createContext(new LocalQueryClient());

export function useQueryClient(): LocalQueryClient {
  return useContext(QueryContext);
}

export function useIsMutating(filters?: { mutationKey?: Key }): number {
  const [, bump] = useState(0);
  const client = useQueryClient();
  useEffect(() => client.subscribeMutations(() => bump((n) => n + 1)), [client]);
  return client.isMutating(filters);
}

export interface UseQueryOptions<T> {
  queryKey: Key;
  queryFn: (ctx: { signal: AbortSignal }) => Promise<T>;
  enabled?: boolean;
  staleTime?: number;
  retry?: boolean | number;
}

export function useQuery<T = unknown>(options: UseQueryOptions<T>) {
  const client = useQueryClient();
  const hash = hashKey(options.queryKey);
  const enabled = options.enabled !== false;
  const staleTime = options.staleTime ?? 0;
  const optsRef = useRef(options);
  optsRef.current = options;
  const [, bump] = useState(0);

  useEffect(() => {
    const entry = client.getOrCreate<T>(optsRef.current.queryKey);
    const listener = () => bump((n) => n + 1);
    if (enabled) {
      entry.listeners.add(listener);
      const isStale = !entry.updatedAt || Date.now() - entry.updatedAt >= staleTime;
      if (entry.data === undefined || isStale) {
        void client.run(entry, optsRef.current.queryFn).catch(() => undefined);
      }
    }
    return () => {
      entry.listeners.delete(listener);
      client.release(entry);
    };
  }, [client, hash, enabled, staleTime]);

  const entry = client.getOrCreate<T>(options.queryKey);
  // Match the upstream query observer: refetch resolves with an error
  // result, including when called fire-and-forget by a Retry button.
  const refetch = useCallback(async () => {
    const current = client.getOrCreate<T>(optsRef.current.queryKey);
    try {
      const data = await client.run(current, optsRef.current.queryFn, true);
      return { data, error: null };
    } catch (error) {
      return { data: current.data, error };
    }
  }, [client, hash]);
  return {
    data: entry.data,
    error: entry.error,
    isLoading: enabled && entry.data === undefined && (entry.fetching || entry.error === undefined),
    isFetching: entry.fetching,
    isError: entry.error !== undefined,
    isSuccess: entry.error === undefined && entry.data !== undefined,
    dataUpdatedAt: entry.updatedAt,
    refetch,
  };
}

export interface UseInfiniteQueryOptions<TPage, TParam> {
  queryKey: Key;
  queryFn: (ctx: { pageParam: TParam; signal: AbortSignal }) => Promise<TPage>;
  initialPageParam: TParam;
  getNextPageParam: (lastPage: TPage, allPages: TPage[]) => TParam | undefined;
  enabled?: boolean;
  staleTime?: number;
}

export function useInfiniteQuery<TPage = unknown, TParam = unknown>(options: UseInfiniteQueryOptions<TPage, TParam>) {
  const [result, setResult] = useState<{ key: string; pages: TPage[] }>({ key: "", pages: [] });
  const [loading, setLoading] = useState(false);
  const [fetchingNext, setFetchingNext] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const optsRef = useRef(options);
  optsRef.current = options;
  const hash = hashKey(options.queryKey);
  const enabled = options.enabled !== false;
  const pages = enabled && result.key === hash ? result.pages : [];
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async (pageParam: TParam, append: boolean) => {
    if (append && active.current) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(!append);
    setFetchingNext(append);
    setError(undefined);
    try {
      const page = await optsRef.current.queryFn({ pageParam, signal: controller.signal });
      if (!controller.signal.aborted) {
        setResult((prev) => ({ key: hash, pages: append ? [...prev.pages, page] : [page] }));
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setLoading(false);
        setFetchingNext(false);
      }
    }
  }, [hash]);

  const loadFirst = useCallback(() => load(optsRef.current.initialPageParam, false), [load]);
  useEffect(() => {
    if (enabled) void loadFirst();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [enabled, loadFirst]);

  const last = pages[pages.length - 1];
  const nextParam = last !== undefined ? options.getNextPageParam(last, pages) : undefined;
  const hasNextPage = enabled && nextParam !== undefined && pages.length > 0;
  const fetchNextPage = useCallback(async () => {
    if (hasNextPage && nextParam !== undefined) await load(nextParam, true);
  }, [hasNextPage, nextParam, load]);

  return {
    data: pages.length ? { pages, pageParams: [] as TParam[] } : undefined,
    hasNextPage,
    isLoading: loading,
    isFetchingNextPage: fetchingNext,
    error,
    fetchNextPage,
    refetch: loadFirst,
  };
}

export interface UseMutationOptions<TData, TVariables> {
  mutationKey?: Key;
  mutationFn: (variables: TVariables) => Promise<TData>;
  onSuccess?: (data: TData, variables: TVariables) => void;
  onError?: (error: unknown, variables: TVariables) => void;
}

export function useMutation<TData = unknown, TVariables = void>(options: UseMutationOptions<TData, TVariables>) {
  const client = useQueryClient();
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [data, setData] = useState<TData | undefined>(undefined);
  const optsRef = useRef(options);
  optsRef.current = options;
  const hash = options.mutationKey ? hashKey(options.mutationKey) : "";
  const varsRef = useRef<TVariables | undefined>(undefined);

  const mutateAsync = useCallback(async (variables: TVariables): Promise<TData> => {
    setPending(true);
    setError(undefined);
    if (hash) client.beginMutation(options.mutationKey);
    try {
      const result = await optsRef.current.mutationFn(variables);
      setData(result);
      optsRef.current.onSuccess?.(result, variables);
      return result;
    } catch (err) {
      setError(err);
      optsRef.current.onError?.(err, variables);
      throw err;
    } finally {
      setPending(false);
      if (hash) client.endMutation(options.mutationKey);
    }
  }, [hash, client]);

  const mutate = useCallback((variables: TVariables) => {
    varsRef.current = variables;
    void mutateAsync(variables).catch(() => undefined);
  }, [mutateAsync]);

  return { mutate, mutateAsync, isPending, isError: error !== undefined, error, data };
}
// </FILEBOX_SPECIFIC_CODE>
