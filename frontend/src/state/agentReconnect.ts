type Waiter = {
  resolve: () => void;
  reject: (error: Error) => void;
};

const waiters = new Map<string, Set<Waiter>>();
const onlineAgents = new Set<string>();
const reconnectListeners = new Set<(agentId: string) => void>();

export function onAgentRegistration(listener: (agentId: string) => void) {
  reconnectListeners.add(listener);
  return () => { reconnectListeners.delete(listener); };
}

export function syncAgentOnlineStatus(agents: { id: string; status: string }[]) {
  const nextOnline = new Set<string>();
  for (const agent of agents) {
    if (agent.status === 'online' || agent.status === 'slow') {
      nextOnline.add(agent.id);
    }
  }
  const newlyOnline = [...nextOnline].filter((id) => !onlineAgents.has(id));
  onlineAgents.clear();
  for (const id of nextOnline) {
    onlineAgents.add(id);
  }
  for (const id of newlyOnline) {
    notifyAgentConnected(id);
  }
}

export function isAgentOnline(agentId: string): boolean {
  return onlineAgents.has(agentId);
}

export function markAgentConnected(agentId: string) {
  onlineAgents.add(agentId);
  notifyAgentConnected(agentId);
  for (const listener of reconnectListeners) listener(agentId);
}

export function markAgentDisconnected(agentId: string) {
  onlineAgents.delete(agentId);
}

export function notifyAgentConnected(agentId: string) {
  const pending = waiters.get(agentId);
  if (!pending) return;
  for (const waiter of pending) {
    waiter.resolve();
  }
  waiters.delete(agentId);
}

export function waitForAgentOnline(
  agentId: string,
  signal?: AbortSignal,
  timeoutMs = 90_000,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (isAgentOnline(agentId)) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const waiter: Waiter = {
      resolve: () => finish(resolve),
      reject: (error) => finish(() => reject(error)),
    };

    let bucket = waiters.get(agentId);
    if (!bucket) {
      bucket = new Set();
      waiters.set(agentId, bucket);
    }
    bucket.add(waiter);

    const timer = window.setTimeout(() => {
      waiter.reject(new Error('Timed out waiting for agent to reconnect'));
    }, timeoutMs);

    const onAbort = () => {
      waiter.reject(new DOMException('Aborted', 'AbortError'));
    };

    const cleanup = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const current = waiters.get(agentId);
      current?.delete(waiter);
      if (current?.size === 0) {
        waiters.delete(agentId);
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
