import { useEffect, useState } from 'react';
import type { AgentInfo } from '../api/client';
import { LAST_AGENT_STORAGE, VIEW_STORAGE } from '../state/navPersistence';
import type { View } from './views';

// Only Files and Explorer are restored on reload. Other views start in Files.
export function useWorkspaceSelection(agents: AgentInfo[]) {
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(() => {
    try { return localStorage.getItem(LAST_AGENT_STORAGE); } catch { return null; }
  });
  const [view, setView] = useState<View>(() => {
    try { return localStorage.getItem(VIEW_STORAGE) === 'explorer' ? 'explorer' : 'files'; }
    catch { return 'files'; }
  });
  const selectedAgent = agents.find(agent => agent.id === selectedAgentId) ?? null;
  // The Hub rebuilds its registry as Agents reconnect. A partial list
  // cannot revoke the user's preference, even after another Agent arrives.

  useEffect(() => {
    try { localStorage.setItem(VIEW_STORAGE, view); } catch { /* ignore */ }
  }, [view]);
  useEffect(() => {
    try {
      if (selectedAgentId) localStorage.setItem(LAST_AGENT_STORAGE, selectedAgentId);
      else localStorage.removeItem(LAST_AGENT_STORAGE);
    } catch { /* ignore */ }
  }, [selectedAgentId]);

  return { selectedAgent, setSelectedAgentId, view, setView };
}
