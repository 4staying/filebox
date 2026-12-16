import { useCallback, useLayoutEffect, useRef } from 'react';
import type { AgentInfo } from '../api/client';
import { usePreviewTabs } from '../hooks/usePreviewTabs';
import type { WorkspacePreview } from './navigation';
import { supportsPreview, type View } from './views';

// All file sources use the same desktop tab / mobile replacement policy.
export function useWorkspacePreview(
  agent: AgentInfo | null,
  view: View,
  isMobile: boolean,
): WorkspacePreview {
  const tabs = usePreviewTabs();
  const { openOrActivate, replaceAll, pruneByRoots, tabs: items } = tabs;
  const agentId = agent?.id;
  const currentAgent = useRef(agentId);
  useLayoutEffect(() => { currentAgent.current = agentId; }, [agentId]);

  const previous = useRef(agent);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = agent;
    if (!items.length) return;
    const unchanged = new Set<string>();
    if (agent && before?.id === agent.id) {
      const paths = new Map(before.roots.filter(r => r.enabled).map(r => [r.name, r.path_display]));
      for (const root of agent.roots) {
        if (root.enabled && paths.get(root.name) === root.path_display) unchanged.add(root.name);
      }
    }
    if (items.some(tab => !unchanged.has(tab.root))) pruneByRoots(unchanged);
  }, [agent, items, pruneByRoots]);

  const openFile = useCallback<WorkspacePreview['openFile']>((root, path, entry, opts) => {
    // A collection item may still be awaiting its stat when the agent changes.
    if (!agentId || currentAgent.current !== agentId) return;
    const open = isMobile ? replaceAll : openOrActivate;
    open({ agentId, root, path, entry, refresh: opts?.refresh });
  }, [agentId, isMobile, replaceAll, openOrActivate]);

  return { tabs, openFile, showMobilePreview: isMobile && supportsPreview(view) && !!tabs.activeTab };
}
