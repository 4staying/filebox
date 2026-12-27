import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { AgentInfo } from '../api/client';
import { PreviewController } from '../state/preview/controller';
import { clearSavedWorkspaces } from '../state/preview/persistence';
import { currentSession, workspaceScopes } from '../state/sessionScope';
import { rootMappings } from '../state/rootIdentity';
import type { WorkspacePreview } from './navigation';
import { supportsPreview, type View } from './views';

export function useWorkspacePreview(
  agent: AgentInfo | null, view: View, isMobile: boolean, confirmed: AgentInfo[],
  loggedIn: boolean | null, offline: boolean,
): WorkspacePreview {
  const session = currentSession();
  const controller = useMemo(() => new PreviewController(session), [session]);
  const tabs = useSyncExternalStore(controller.subscribe, controller.get);
  const agentId = agent?.id;
  const mapping = agent && rootMappings(agent.roots);
  const lifetime = useMemo(() => ({ agentId, mapping, registration: agent?.registration_id }),
    [agentId, mapping, agent?.registration_id]);
  const active = useRef(lifetime);

  useLayoutEffect(() => {
    if (loggedIn === false) clearSavedWorkspaces();
    if (!loggedIn) return;
    const visible = () => {
      if (document.visibilityState === 'visible') controller.resources.revalidate();
      else controller.save();
    };
    const end = () => controller.reset();
    session.addEventListener('abort', end);
    window.addEventListener('pagehide', controller.save);
    document.addEventListener('visibilitychange', visible);
    const release = controller.attach();
    return () => {
      release();
      session.removeEventListener('abort', end);
      window.removeEventListener('pagehide', controller.save);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [controller, session, loggedIn]);

  useLayoutEffect(() => {
    active.current = lifetime;
    if (!loggedIn) return;
    if (!confirmed.length && !workspaceScopes.has(confirmed)) return controller.disconnect();
    // A dirty health snapshot may arrive ahead of the confirming poll.
    // Never hydrate a saved path until its scope and mapping agree.
    const verified = agent && confirmed.find(a => a.id === agent.id);
    const current = agent && verified && verified.registration_id === agent.registration_id &&
      rootMappings(verified.roots) === lifetime.mapping ? agent : null;
    controller.connect(current, confirmed, isMobile, workspaceScopes.get(confirmed) ?? null,
      offline || agent?.status === 'offline');
  }, [agent, confirmed, controller, lifetime, loggedIn, isMobile, offline]);

  const openFile = useCallback<WorkspacePreview['openFile']>((root, path, entry, opts) => {
    if (lifetime.agentId && active.current === lifetime) {
      controller.open({ agentId: lifetime.agentId, root, path, entry }, opts);
    }
  }, [controller, lifetime]);
  return { tabs, openFile, showMobilePreview: isMobile && supportsPreview(view) && tabs.visible };
}
