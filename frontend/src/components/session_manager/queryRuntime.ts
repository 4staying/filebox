// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); lightweight React query/mutation runtime replacing TanStack Query.
// Filebox custom module replacing a cc-switch-only dependency (no Tauri/Radix/TanStack/lucide).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useCallback, useEffect, useRef, useState } from "react";

type Key = readonly unknown[];

interface Entry<T = unknown> {
  key: Key;
  data?: T;
  error: unknown;
  updatedAt: number;
  fetching: boolean;
  promise?: Promise<T>;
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

class LocalQueryClient {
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
    if (entry.promise && "use" === "use" && !force) return entry.promise;
    entry.controller?.abort();
    const controller = new AbortController();
    entry.controller = controller;
    entry.fetching = true;
    this.notify(entry);
    const promise = Promise.resolve()
      .then(() => fn({ signal: controller.signal }))
      .then(
        (data) => {
          entry.data = data;
          entry.error = undefined;
          entry.updatedAt = Date.now();
          return data;
        },
        (error) => {
          entry.error = error;
          throw error;
        }
      )
      .finally(() => {
        if (entry.promise === promise) entry.promise = undefined;
        entry.fetching = false;
        this.notify(entry);
      });
    entry.promise = promise;
    return promise;
  }

  invalidateQueries(filters?: { queryKey?: Key }): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    for (const entry of this.entries.values()) {
      if (!filters?.queryKey || partialMatch(entry.key, filters.queryKey)) {
        if (entry.queryFn) {
          tasks.push(this.run(entry, entry.queryFn, true).catch(() => undefined));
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

const defaultClient = new LocalQueryClient();

export function useQueryClient(): LocalQueryClient {
  return defaultClient;
}

export function useIsMutating(filters?: { mutationKey?: Key }): number {
  const [, bump] = useState(0);
  useEffect(() => defaultClient.subscribeMutations(() => bump((n) => n + 1)), []);
  return defaultClient.isMutating(filters);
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
    const entry = client.getOrCreate<T>(options.queryKey);
    const listener = () => bump((n) => n + 1);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }, [client, hash]);

  useEffect(() => {
    if (!enabled) return;
    const entry = client.getOrCreate<T>(options.queryKey);
    const isStale = Date.now() - entry.updatedAt >= staleTime;
    if (entry.data === undefined || isStale) {
      void client.run(entry, optsRef.current.queryFn).catch(() => undefined);
    }
  }, [client, hash, enabled, staleTime]);

  const entry = client.getOrCreate<T>(options.queryKey);
  const refetch = useCallback(() => client.run(entry, optsRef.current.queryFn, true), [client, hash]);
  return {
    data: entry.data,
    error: entry.error,
    isLoading: enabled && entry.data === undefined && entry.fetching,
    isFetching: entry.fetching,
    isError: entry.error !== undefined,
    isSuccess: entry.error === undefined && entry.data !== undefined,
    dataUpdatedAt: entry.updatedAt,
    refetch,
  };
}

export interface UseInfiniteQueryOptions<TPage, TParam> {
  queryKey: Key;
  queryFn: (ctx: { pageParam: TParam }) => Promise<TPage>;
  initialPageParam: TParam;
  getNextPageParam: (lastPage: TPage, allPages: TPage[]) => TParam | undefined;
  enabled?: boolean;
  staleTime?: number;
}

export function useInfiniteQuery<TPage = unknown, TParam = unknown>(options: UseInfiniteQueryOptions<TPage, TParam>) {
  const [pages, setPages] = useState<TPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetchingNext, setFetchingNext] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const optsRef = useRef(options);
  optsRef.current = options;
  const hash = hashKey(options.queryKey);
  const enabled = options.enabled !== false;

  const loadFirst = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const first = await optsRef.current.queryFn({ pageParam: optsRef.current.initialPageParam });
      setPages([first]);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [hash]);

  useEffect(() => {
    if (!enabled) { setPages([]); return; }
    void loadFirst();
  }, [enabled, loadFirst]);

  const last = pages[pages.length - 1];
  const nextParam = last !== undefined ? options.getNextPageParam(last, pages) : undefined;
  const hasNextPage = enabled && nextParam !== undefined && pages.length > 0;

  const fetchNextPage = useCallback(async () => {
    if (fetchingNext || !pages.length) return;
    const lastPage = pages[pages.length - 1];
    const param = optsRef.current.getNextPageParam(lastPage, pages);
    if (param === undefined) return;
    setFetchingNext(true);
    try {
      const page = await optsRef.current.queryFn({ pageParam: param });
      setPages((prev) => [...prev, page]);
    } catch (err) {
      setError(err);
    } finally {
      setFetchingNext(false);
    }
  }, [fetchingNext, pages]);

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
    if (hash) defaultClient.beginMutation(options.mutationKey);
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
      if (hash) defaultClient.endMutation(options.mutationKey);
    }
  }, [hash]);

  const mutate = useCallback((variables: TVariables) => {
    varsRef.current = variables;
    void mutateAsync(variables).catch(() => undefined);
  }, [mutateAsync]);

  return { mutate, mutateAsync, isPending, isError: error !== undefined, error, data };
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
