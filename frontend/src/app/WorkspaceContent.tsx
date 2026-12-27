import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useUploadQueue } from '../hooks/useUploadQueue';
import type { AgentInfo } from '../api/client';
import { AgentSettings } from '../components/AgentSettings';
import { CollectionsView } from '../components/CollectionsView';
import { ExplorerView } from '../components/ExplorerView';
import { FileBrowser } from '../components/FileBrowser';
import { HubActivity } from '../components/HubActivity';
import { LoginAudit } from '../components/LoginAudit';
import { NoAgentSelected } from '../components/NoAgentSelected';
import { PortsView } from '../components/PortsView';
import { PreviewWorkspace } from '../components/PreviewWorkspace';
import { SystemStats } from '../components/SystemStats';
import { WorkspaceSplit } from '../components/WorkspaceSplit';
import { MobilePreview } from './MobilePreview';
import { Transfer } from './Transfer';
import { usePreviewKeys } from './usePreviewKeys';
import type { FolderNavigation, PanelControls, WorkspaceLocation, WorkspacePreview } from './navigation';
import { supportsPreview, type View } from './views';

interface Props {
  agents: AgentInfo[];
  confirmedAgents: AgentInfo[];
  isMobile: boolean;
  location: WorkspaceLocation;
  browser: FolderNavigation;
  preview: WorkspacePreview;
  search: PanelControls;
  onOpenSidebar: () => void;
  onOpenTransfer: () => void;
  pickerOpen: boolean;
  previewPickerOpen?: boolean;
  onAddToCollection: (
    root: string,
    path: string,
    anchor?: HTMLElement | null,
    point?: { x: number; y: number } | null,
  ) => void;
  onRefresh: () => void;
}

export function WorkspaceContent({
  agents, confirmedAgents, isMobile, location, browser, preview, search, onOpenSidebar, onOpenTransfer,
  pickerOpen, previewPickerOpen = false, onAddToCollection, onRefresh,
}: Props) {
  const uploads = useUploadQueue(confirmedAgents);
  const { selectedAgent: agent, view, sameViewTick, selectAgent } = location;
  const { tabs: previewTabs, showMobilePreview, openFile } = preview;
  const { selectedRoot, currentPath, applyNav, switchRoot, revealFolder, explorerLocate } = browser;
  const { activeTab } = previewTabs;
  const onEntriesChange = usePreviewKeys(view, previewTabs, pickerOpen, search.open, search.close);
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const stored = localStorage.getItem('filebox.splitRatio');
      const v = stored ? parseFloat(stored) : 0.5;
      if (isNaN(v)) return 0.5;
      return Math.max(0.2, Math.min(0.8, v));
    } catch {
      return 0.5;
    }
  });
  useEffect(() => {
    try { localStorage.setItem('filebox.splitRatio', String(splitRatio)); } catch { /* ignore */ }
  }, [splitRatio]);

  // Desktop Focus Preview mode: collapse the left navigator without unmounting
  // either side. Keyed to the active file navigator + nav position so switching
  // to another navigator, revealing a folder/pin, switching agents, or closing
  // all tabs restores the split view automatically without cascading effects.
  const fileView = supportsPreview(view) ? view : null;
  const navSig = `${agent?.id ?? ''}:${selectedRoot ?? ''}:${currentPath}:${explorerLocate?.nonce ?? ''}`;
  const [expandedAnchor, setExpandedAnchor] = useState<{
    fileView: View;
    navSig: string;
    sameViewTick: number;
  } | null>(null);
  const anchorStale = expandedAnchor !== null && (
    !activeTab
    || isMobile
    || expandedAnchor.navSig !== navSig
    || (fileView !== null && expandedAnchor.fileView !== fileView)
    // Re-clicking the already-active file navigator in the Sidebar restores the split view.
    || expandedAnchor.sameViewTick !== sameViewTick
  );
  if (anchorStale) setExpandedAnchor(null);
  const previewExpanded = expandedAnchor !== null && !anchorStale;

  const focusContextRef = useRef({ fileView, navSig, sameViewTick });
  useLayoutEffect(() => {
    focusContextRef.current = { fileView, navSig, sameViewTick };
  }, [fileView, navSig, sameViewTick]);

  const togglePreviewExpanded = useCallback(() => {
    const ctx = focusContextRef.current;
    setExpandedAnchor(prev => {
      const isCurrentlyExpanded = prev !== null
        && prev.navSig === ctx.navSig
        && prev.sameViewTick === ctx.sameViewTick
        && (ctx.fileView === null || prev.fileView === ctx.fileView);
      if (isCurrentlyExpanded || !ctx.fileView) return null;
      return { fileView: ctx.fileView, navSig: ctx.navSig, sameViewTick: ctx.sameViewTick };
    });
  }, []);

  const handleRevealInBrowser = useCallback((root: string, path: string) => {
    setExpandedAnchor(null);
    revealFolder(root, path);
  }, [revealFolder]);

  // Stabilize the agent slice passed to memoized PreviewWorkspace so periodic
  // health polls (rtt_ms / last_seen churn) never force preview re-renders.
  const previewAgentSig = agent
    ? JSON.stringify([
      agent.id,
      !!agent.capabilities?.office_pdf_preview,
      agent.roots.map(r => [r.name, r.path_display, r.enabled]),
    ])
    : '';
  const previewAgent = useMemo(
    () => (agent ? { id: agent.id, roots: agent.roots, capabilities: agent.capabilities } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- previewAgentSig tracks preview-relevant fields
    [previewAgentSig],
  );

  if (!agent && view !== 'audit' && view !== 'activity') {
    return (
      <div style={styles.contentArea}>
        <NoAgentSelected
          agents={agents}
          isMobile={isMobile}
          onOpenSidebar={isMobile ? onOpenSidebar : undefined}
          onSelectAgent={selectAgent}
        />
      </div>
    );
  }

  const workbenchVisible = supportsPreview(view) && !showMobilePreview;
  const desktopPreview = previewAgent && !isMobile && activeTab
    ? (
      <PreviewWorkspace
        key={previewAgent.id}
        agent={previewAgent}
        previewTabs={previewTabs}
        onRevealInBrowser={handleRevealInBrowser}
        onAddToCollection={onAddToCollection}
        collectionPickerOpen={previewPickerOpen}
        expanded={previewExpanded}
        onToggleExpand={togglePreviewExpanded}
      />
    )
    : null;
  const listCollapsed = !isMobile && previewExpanded && !!desktopPreview;
  const navigatorActive = workbenchVisible && !listCollapsed;

  // Secondary non-file views mount on demand. The file workbench (Files,
  // Explorer, Collections + persistent PreviewWorkspace) stays mounted in one
  // stable split host and parks offscreen when another view is active.
  function secondaryView() {
    if (view === 'activity') return <HubActivity agents={agents} />;
    if (view === 'audit') return <LoginAudit />;
    if (!agent) return null;
    switch (view) {
      case 'files':
      case 'explorer':
      case 'collections':
      case 'transfer':
        return null;
      case 'ports':
        return <PortsView key={agent.id} agent={agent} onRefresh={onRefresh} />;
      case 'settings':
        return <AgentSettings key={agent.id} agent={agent} onRefresh={onRefresh} />;
      case 'stats':
        return <SystemStats agentId={agent.id} />;
      default:
        return view satisfies never;
    }
  }

  const secondary = secondaryView();
  return (
    <div style={styles.contentArea}>
      {agent && (
        <>
          {/* Single persistent desktop workbench: left navigator swaps lenses
              (Files / Explorer / Collections) while the right PreviewWorkspace
              stays mounted at one stable React tree position. When visiting
              non-file views (System / Ports / Transfer / Settings / Activity / Audit),
              the workbench parks offscreen (never visibility:hidden or
              display:none) so WebKit iframes, PDFs and Monaco survive intact. */}
          <div
            data-workbench-state={workbenchVisible ? 'visible' : 'parked'}
            style={workbenchVisible ? styles.workbenchVisible : styles.workbenchParked}
            inert={!workbenchVisible || undefined}
            aria-hidden={!workbenchVisible || undefined}
          >
            <WorkspaceSplit
              splitRatio={splitRatio}
              onSplitRatioChange={setSplitRatio}
              showPreview={!!desktopPreview}
              listCollapsed={listCollapsed}
              list={(
                <div style={styles.navigatorHost}>
                  <div
                    style={view === 'files' ? styles.navPane : styles.navPaneHidden}
                    inert={view !== 'files' || !navigatorActive || undefined}
                    aria-hidden={view !== 'files' || !navigatorActive || undefined}
                  >
                    <FileBrowser
                      active={navigatorActive && view === 'files'}
                      registrationId={agent.registration_id}
                      offline={agent.status === 'offline'}
                      agentId={agent.id}
                      roots={agent.roots}
                      onFileSelect={openFile}
                      onEntriesChange={onEntriesChange}
                      onRootsChange={onRefresh}
                      onAddToCollection={onAddToCollection}
                      selectedRoot={selectedRoot}
                      currentPath={currentPath}
                      onApplyNav={applyNav}
                      onSwitchRoot={switchRoot}
                    />
                  </div>
                  <div
                    style={view === 'explorer' ? styles.navPane : styles.navPaneHidden}
                    inert={view !== 'explorer' || !navigatorActive || undefined}
                    aria-hidden={view !== 'explorer' || !navigatorActive || undefined}
                  >
                    <ExplorerView
                      agentId={agent.id}
                      roots={agent.roots}
                      active={navigatorActive && view === 'explorer'}
                      currentDir={selectedRoot ? { root: selectedRoot, path: currentPath } : null}
                      locateRequest={explorerLocate}
                      onNavigateDir={applyNav}
                      onFileSelect={openFile}
                      onAddToCollection={onAddToCollection}
                      onRootsChange={onRefresh}
                    />
                  </div>
                  {view === 'collections' && (
                    <div style={styles.navPane}>
                      <CollectionsView
                        key={agent.id}
                        agent={agent}
                        previewTabs={previewTabs}
                        onFileSelect={openFile}
                        onOpenInFiles={handleRevealInBrowser}
                        onRefresh={onRefresh}
                        active={workbenchVisible}
                      />
                    </div>
                  )}
                </div>
              )}
              preview={desktopPreview}
            />
          </div>
          {showMobilePreview && activeTab && (
            <MobilePreview
              agent={agent}
              tab={activeTab}
              onRefresh={previewTabs.refresh}
              onReveal={handleRevealInBrowser}
              onAddToCollection={onAddToCollection}
            />
          )}
          <Transfer uploads={uploads} agent={agent} active={view === 'transfer'} onOpen={onOpenTransfer} />
        </>
      )}
      {secondary && (
        <div style={{ ...styles.secondaryView, ...(showMobilePreview ? styles.navPaneHidden : {}) }}>
          {secondary}
        </div>
      )}
    </div>
  );
}

const styles = {
  contentArea: { flex: 1, display: 'flex', overflow: 'hidden', minWidth: 0, minHeight: 0, position: 'relative' },
  // ── Unified file workbench ──
  workbenchVisible: { display: 'flex', flex: 1, overflow: 'hidden', minWidth: 0, minHeight: 0 },
  // Offscreen park (same contract as previewKeepAlive.keepAliveParkStyle):
  // keeps real layout dimensions and skips visibility:hidden / display:none so
  // WebKit iframes and virtualized PDFs never lose paint or scroll state.
  workbenchParked: {
    position: 'absolute', top: 0, left: -10000, width: '100%', height: '100%',
    opacity: 0, pointerEvents: 'none', display: 'flex', overflow: 'hidden',
    contain: 'strict',
  },
  navigatorHost: {
    position: 'relative', flex: 1, display: 'flex', flexDirection: 'column',
    minWidth: 0, minHeight: 0, overflow: 'hidden',
  },
  navPane: {
    flex: 1, display: 'flex', flexDirection: 'column',
    minWidth: 0, minHeight: 0, overflow: 'hidden',
  },
  // Left navigators contain no iframes, so off-flow visibility:hidden preserves
  // virtual-list scroll positions natively while contain:strict isolates layout.
  navPaneHidden: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    visibility: 'hidden', opacity: 0, pointerEvents: 'none',
    display: 'flex', flexDirection: 'column', overflow: 'hidden',
    contain: 'strict',
  },
  secondaryView: {
    flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden',
    display: 'flex', flexDirection: 'column',
  },
} satisfies Record<string, React.CSSProperties>;
