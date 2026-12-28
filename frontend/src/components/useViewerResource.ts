import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import { ResourceStore } from '../state/preview/resources';

export interface Binding {
  store: ResourceStore;
  owner: string;
  resourceKey: string;
}

type Reader = Parameters<ResourceStore['standalone']>[0];
export const PreviewResource = createContext<Binding | null>(null);

export function useResourceSnapshot({ store, owner, resourceKey }: Binding) {
  return useSyncExternalStore(
    useCallback((listener) => store.subscribe(resourceKey, listener), [store, resourceKey]),
    useCallback(() => store.get(resourceKey, owner), [store, resourceKey, owner]),
  );
}

// Production bodies only subscribe. A separately mounted viewer (without a
// workspace) can still own an isolated request, using the same IO pipeline.
export function useViewerResource(standalone: Reader | null) {
  const workspace = useContext(PreviewResource);
  const binding = useMemo(() => workspace ?? {
    store: new ResourceStore(), owner: 'single', resourceKey: 'single',
  }, [workspace]);
  const { store, owner, resourceKey } = binding;
  useEffect(() => {
    if (workspace || !standalone) return;
    let current = true;
    queueMicrotask(() => {
      if (current) store.standalone(standalone);
    });
    return () => { current = false; store.clear(); };
  }, [workspace, standalone, store]);
  const snapshot = useResourceSnapshot(binding);
  const cancel = useCallback(() => store.cancel(resourceKey, owner), [store, resourceKey, owner]);
  const retry = useCallback(() => store.retry(resourceKey, owner), [store, resourceKey, owner]);
  const forceLoad = useCallback(() => store.confirm(resourceKey), [store, resourceKey]);
  const reportError = useCallback((error: unknown) => store.reportError(resourceKey, owner, snapshot.version, error),
    [store, resourceKey, owner, snapshot.version]);
  return { ...binding, snapshot, cancel, retry, forceLoad, reportError };
}

export function useFileGate(opts: {
  agentId: string;
  root: string;
  path: string;
  threshold: number;
}) {
  const { agentId, root, path, threshold } = opts;
  const fallback = useMemo<Reader>(() => ({
    agentId, root, path, threshold, id: 'single', key: 'single', format: 'html',
  }), [agentId, root, path, threshold]);
  const { snapshot, cancel, retry, forceLoad, reportError, store, owner, resourceKey } = useViewerResource(fallback);
  const active = useSyncExternalStore(
    useCallback(listener => store.subscribe(resourceKey, listener), [store, resourceKey]),
    () => store.active(resourceKey, owner),
  );
  const { size, retrying, version, slow } = snapshot;
  const error = version || size !== null ? null : snapshot.error;
  return {
    size, error, retrying, version, cancel, retry, forceLoad, reportError, slow, active,
    reconnecting: snapshot.reconnecting,
    sizeUnknown: size === null && error === null,
    isLarge: size !== null && size >= threshold,
    bypassed: version > 0 || snapshot.status !== 'confirm',
  };
}

function useBody(url: string, enabled: boolean, agentId: string, format: 'text' | 'pdf') {
  const fallback = useMemo<Reader | null>(() => !enabled ? null : ({
    agentId, root: '', path: '', threshold: Infinity, id: 'single', key: 'single', format, url,
  }), [url, enabled, agentId, format]);
  const { snapshot, cancel, retry } = useViewerResource(fallback);
  const { text, data, mime, status, version, retrying, received, total, slow } = snapshot;
  const error = enabled && !version ? snapshot.error : null;
  return {
    text: enabled ? text : null, data: enabled ? data : null, mime, version, error,
    loading: enabled && !version && !error,
    refreshing: !!version && (status === 'loading' || status === 'checking'),
    retrying, cancel, retry, received, total, slow,
  };
}

export function useFetchText(url: string, enabled = true, agentId = '') {
  return useBody(url, enabled, agentId, 'text');
}

export function useFetchBytes(url: string, enabled = true, agentId = '') {
  return useBody(url, enabled, agentId, 'pdf');
}
