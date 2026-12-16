import { useLayoutEffect, useRef, useState } from 'react';
import { cancelRequest, friendlyMessage, workspaceSearch, type AgentInfo, type SearchMode, type WorkspaceSearchResult } from '../api/client';
import { throwIfAgentError } from '../api/retry';
import { rootIdentity } from '../state/rootIdentity';
import { useSse } from '../state/events';
import { useLatestRequest } from './useLatestRequest';

type Query = Omit<Parameters<typeof workspaceSearch>[1], 'client_nonce'>;

interface SearchScope {
  root: string;
  mapping: string;
}

interface RunningSearch {
  scope: SearchScope;
  nonce: string;
  requestId?: string;
}

interface SearchState {
  scope: SearchScope | null;
  result: WorkspaceSearchResult | null;
  error: string | null;
  loading: boolean;
  runningMode: SearchMode;
  slow: boolean;
  progressText: string | null;
  scannedLive: number | null;
}

const idle: SearchState = {
  scope: null, result: null, error: null, loading: false, runningMode: 'find',
  slow: false, progressText: null, scannedLive: null,
};

// Owned by the per-agent search workspace, independent of the visible shell.
// Only a Hub start event with our nonce may bind a server request ID.
export function useSearchTask({ id: agentId, roots }: Pick<AgentInfo, 'id' | 'roots'>) {
  const requests = useLatestRequest();
  const current = useRef<RunningSearch | null>(null);
  const [state, setState] = useState(idle);

  // Bind both a pending search and its published hits to the physical folder
  // that was searched. Editing the form or changing unrelated roots is safe.
  const { scope } = state;
  if (scope && scope.mapping !== rootIdentity(agentId, roots, scope.root)) {
    setState({ ...idle, error: 'Search root changed. Run the search again.' });
  }
  useLayoutEffect(() => {
    const running = current.current?.scope;
    if (running && running.mapping !== rootIdentity(agentId, roots, running.root)) requests.cancel();
  }, [agentId, roots, requests]);

  useSse(({ event, data }) => {
    const job = current.current;
    if (!job || event !== 'progress' || data.phase !== 'search') return;
    const id = data.req_id;
    if (typeof id !== 'string' || !id) return;
    if (!job.requestId) {
      if (data.client_nonce !== job.nonce) return;
      job.requestId = id;
    }
    if (job.requestId !== id) return;
    setState(previous => ({
      ...previous,
      scannedLive: typeof data.processed === 'number' ? data.processed : previous.scannedLive,
      progressText: typeof data.message === 'string' && data.message ? data.message : previous.progressText,
    }));
  });

  async function run(query: Query) {
    if (!query.root || (query.mode === 'content' && !query.query)) {
      setState(previous => ({ ...previous, error: !query.root ? 'Select a root first' : 'Enter a search pattern' }));
      return;
    }
    const signal = requests.begin();
    const scope = { root: query.root, mapping: rootIdentity(agentId, roots, query.root) };
    const job: RunningSearch = {
      scope,
      nonce: typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `search_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    };
    current.current = job;
    setState({ ...idle, scope, loading: true, runningMode: query.mode, progressText: 'Starting search…', scannedLive: 0 });
    const timer = setTimeout(() => setState(previous => ({ ...previous, slow: true })), 8000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      current.current = null;
      if (job.requestId) void cancelRequest(agentId, job.requestId).catch(() => {});
    }, { once: true });

    try {
      const data = throwIfAgentError(await workspaceSearch(agentId, { ...query, client_nonce: job.nonce }, signal));
      if (!signal.aborted) setState({ ...idle, scope, result: data.result });
    } catch (error) {
      if (!signal.aborted) setState({ ...idle, error: friendlyMessage(error) });
    } finally {
      clearTimeout(timer);
      if (current.current === job) current.current = null;
      requests.finish(signal);
    }
  }

  function cancel() {
    requests.cancel();
    setState({ ...idle, error: 'Cancelled' });
  }

  return { ...state, run, cancel };
}
