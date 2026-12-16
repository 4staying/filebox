import { rootIdentity } from '../state/rootIdentity';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentInfo } from '../api/client';
import {
  findNearestExistingDir, loadNavPosMap, loadPathMemoryMap, memKey, persistNavState,
} from '../state/navPersistence';

interface ActiveRoot {
  agentId: string;
  root: string;
}

// Keep the live root stable across telemetry updates and reordering. A fallback
// lasts for this visit only. Returning to an agent restores its preferred root.
function resolveRoot(agent: AgentInfo | null, active: ActiveRoot | null, preferred?: string) {
  if (!agent) return null;
  const enabled = (name?: string) => agent.roots.some(r => r.enabled && r.name === name);
  if (active?.agentId === agent.id && enabled(active.root)) return active.root;
  if (preferred && enabled(preferred)) return preferred;
  return agent.roots.find(r => r.enabled)?.name ?? null;
}

export function useBrowsePosition(agent: AgentInfo | null) {
  const [memory, setMemory] = useState(() => ({
    positions: loadNavPosMap(),
    paths: loadPathMemoryMap(),
    persist: false,
  }));
  const [active, setActive] = useState<ActiveRoot | null>(null);
  const agentId = agent?.id;
  const saved = agentId ? memory.positions.get(agentId) : undefined;
  const selectedRoot = resolveRoot(agent, active, saved?.root);
  function rememberedPath(root: string) {
    if (!agentId) return '/';
    if (saved?.root === root) return saved.path;
    return memory.paths.get(memKey(agentId, root)) || '/';
  }
  const currentPath = selectedRoot ? rememberedPath(selectedRoot) : '/';

  // Resolve before children fetch. Never put a temporary choice in either
  // persistent map, which can be flushed by navigation on a different agent.
  if (agentId && selectedRoot) {
    if (active?.agentId !== agentId || active.root !== selectedRoot) {
      setActive({ agentId, root: selectedRoot });
    }
  } else if (active) {
    setActive(null);
  }

  useEffect(() => {
    if (memory.persist) persistNavState(memory.positions, memory.paths);
  }, [memory]);

  const applyNav = useCallback((root: string, path: string) => {
    if (!agentId) return;
    setActive({ agentId, root });
    setMemory(previous => {
      const positions = new Map(previous.positions).set(agentId, { root, path });
      const paths = new Map(previous.paths);
      const outgoing = previous.positions.get(agentId);
      if (outgoing) paths.set(memKey(agentId, outgoing.root), outgoing.path);
      paths.set(memKey(agentId, root), path);
      return { positions, paths, persist: true };
    });
  }, [agentId]);

  function switchRoot(root: string) {
    applyNav(root, rememberedPath(root));
  }

  const validated = useRef(new Map<string, string>());
  const mapping = agent && rootIdentity(agent.id, agent.roots, selectedRoot);
  const offline = agent?.status === 'offline';
  useLayoutEffect(() => {
    if (!agentId || !selectedRoot || !mapping || offline) return;
    const key = memKey(agentId, selectedRoot);
    if (validated.current.get(key) === mapping) return;
    if (currentPath === '/') {
      validated.current.set(key, mapping);
      return;
    }
    const controller = new AbortController();
    void findNearestExistingDir(agentId, selectedRoot, currentPath, controller.signal).then(nearest => {
      if (controller.signal.aborted || nearest === null) return;
      validated.current.set(key, mapping);
      if (nearest === currentPath) return;

      // Repair only this root's remembered path. A missing fallback folder
      // must not replace the user's preferred root.
      setMemory(previous => {
        const positions = new Map(previous.positions);
        const preferred = positions.get(agentId);
        if (preferred?.root === selectedRoot && preferred.path === currentPath) {
          positions.set(agentId, { root: selectedRoot, path: nearest });
        }
        const paths = new Map(previous.paths).set(key, nearest);
        return { positions, paths, persist: true };
      });
    });
    return () => controller.abort();
  }, [agentId, selectedRoot, currentPath, offline, mapping]);

  return { selectedRoot, currentPath, applyNav, switchRoot };
}
