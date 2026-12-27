import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AgentInfo } from '../api/client';
import type { FolderNavigation, PanelControls, SearchControls, WorkspaceLocation } from './navigation';
import { useBrowsePosition } from './useBrowsePosition';
import { useWorkspacePreview } from './useWorkspacePreview';
import { useWorkspaceSelection } from './useWorkspaceSelection';

function usePanel(): PanelControls {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, show, close };
}

// Coordinate intents spanning multiple domains. Each domain owns its state,
// persistence, and effects. Search overlays the active workspace view.
export function useWorkspaceNavigation(agents: AgentInfo[], isMobile: boolean, confirmedAgents: AgentInfo[], loggedIn: boolean | null, offline: boolean) {
  const { selectedAgent, setSelectedAgentId, view, setView } = useWorkspaceSelection(agents);
  const preview = useWorkspacePreview(selectedAgent, view, isMobile, confirmedAgents, loggedIn, offline);
  const { collapse } = preview.tabs;
  const position = useBrowsePosition(selectedAgent);
  const { applyNav } = position;
  const drawer = usePanel();
  const panel = usePanel();
  const { close: closeSearch } = panel;
  const [explorerLocate, setExplorerLocate] = useState<{ nonce: number } | null>(null);
  const [sameViewTick, setSameViewTick] = useState(0);
  const viewRef = useRef(view);
  useLayoutEffect(() => { viewRef.current = view; }, [view]);

  const location: WorkspaceLocation = {
    selectedAgent,
    view,
    sameViewTick,
    selectAgent(id) {
      setSelectedAgentId(id);
      setView('files');
      if (isMobile) drawer.close();
    },
    navigate(next) {
      if (isMobile && next !== view) collapse();
      if (next === view) setSameViewTick(n => n + 1);
      setView(next);
      if (isMobile) drawer.close();
    },
  };

  const search: SearchControls = {
    ...panel,
    toggle() {
      if (panel.open) panel.close();
      else panel.show();
      if (isMobile) drawer.close();
    },
    previewHit(root, path, line) {
      if (isMobile) panel.close();
      if (view !== 'explorer') setView('files');
      const name = path.split('/').filter(Boolean).pop() ?? path;
      preview.openFile(root, path, {
        name, entry_type: 'file', size: null, modified: null, denied: false,
      }, { mode: 'keep', line: line ?? undefined });
    },
  };

  // Keep this callback stable across view switches, splitter drags and tab changes
  // so memoized PreviewWorkspace never re-renders on navigation.
  const revealFolder = useCallback((root: string, path: string) => {
    if (isMobile) {
      closeSearch();
      collapse();
    }
    if (viewRef.current === 'explorer') {
      // Repeated reveals of the same directory must re-arm the notice.
      setExplorerLocate(previous => ({ nonce: (previous?.nonce ?? 0) + 1 }));
    } else {
      setView('files');
    }
    applyNav(root, path);
  }, [isMobile, closeSearch, collapse, setView, applyNav]);

  const browser: FolderNavigation = { ...position, revealFolder, explorerLocate };

  function openPin(root: string, path: string) {
    if (isMobile) {
      collapse();
      drawer.close();
    }
    setView('files');
    applyNav(root, path);
  }

  const openTransfer = useCallback(() => setView('transfer'), [setView]);
  return { location, drawer, search, browser, preview, openPin, openTransfer };
}
