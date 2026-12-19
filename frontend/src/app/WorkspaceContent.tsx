import { useEffect, useState, type ReactNode } from 'react';
import { useUploadQueue } from '../hooks/useUploadQueue';
import type { AgentInfo } from '../api/client';
import { AgentSettings } from '../components/AgentSettings';
import { CollectionsView } from '../components/CollectionsView';
import { ExplorerView } from '../components/ExplorerView';
import { FileBrowser } from '../components/FileBrowser';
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
  pickerOpen, onAddToCollection, onRefresh,
}: Props) {
  const uploads = useUploadQueue(confirmedAgents);
  const { selectedAgent: agent, view, selectAgent } = location;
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

  if (!agent && view !== 'audit') {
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

  const split = { splitRatio, onSplitRatioChange: setSplitRatio };
  const desktopPreview = agent && !isMobile && activeTab
    ? (
      <PreviewWorkspace
        agent={agent}
        previewTabs={previewTabs}
        onRevealInBrowser={revealFolder}
        onAddToCollection={onAddToCollection}
      />
    )
    : null;

  // These views mount on demand. Files, Explorer and the drop target below
  // have independent lifetimes and must keep their places in the tree.
  function secondaryView() {
    if (view === 'audit') return <LoginAudit />;
    if (!agent) return null;
    switch (view) {
      case 'files':
      case 'explorer':
      case 'transfer':
        return null;
      case 'ports':
        return <PortsView key={agent.id} agent={agent} onRefresh={onRefresh} />;
      case 'settings':
        return <AgentSettings key={agent.id} agent={agent} onRefresh={onRefresh} />;
      case 'stats':
        return <SystemStats agentId={agent.id} />;
      case 'collections':
        return (
          <CollectionsView
            {...split}
            agent={agent}
            previewTabs={previewTabs}
            onFileSelect={openFile}
            onOpenInFiles={revealFolder}
            onRefresh={onRefresh}
            hideList={showMobilePreview}
            hidePreview={isMobile}
          />
        );
      default:
        return view satisfies never;
    }
  }

  const secondary = secondaryView();
  return (
    <div style={styles.contentArea}>
      {agent && (
        <>
          <BrowserPanel {...split} visible={view === 'files' && !showMobilePreview} preview={desktopPreview}>
            <FileBrowser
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
          </BrowserPanel>
          <BrowserPanel {...split} visible={view === 'explorer' && !showMobilePreview} preview={desktopPreview}>
            <ExplorerView
              agentId={agent.id}
              roots={agent.roots}
              active={view === 'explorer' && !showMobilePreview}
              currentDir={selectedRoot ? { root: selectedRoot, path: currentPath } : null}
              locateRequest={explorerLocate}
              onNavigateDir={applyNav}
              onFileSelect={openFile}
              onAddToCollection={onAddToCollection}
              onRootsChange={onRefresh}
            />
          </BrowserPanel>
          {showMobilePreview && activeTab && (
            <MobilePreview
              agent={agent}
              tab={activeTab}
              onRefresh={previewTabs.refresh}
              onReveal={revealFolder}
              onAddToCollection={onAddToCollection}
            />
          )}
          <Transfer uploads={uploads} agent={agent} active={view === 'transfer'} onOpen={onOpenTransfer} />
        </>
      )}
      {secondary && (
        <div style={{ ...styles.secondaryView, ...(showMobilePreview ? styles.filesViewHidden : {}) }}>
          {secondary}
        </div>
      )}
    </div>
  );
}

interface BrowserPanelProps {
  visible: boolean;
  children: ReactNode;
  preview: ReactNode;
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
}

// Use the same parent on both sides of the mobile breakpoint. The list stays
// mounted and measurable. Only a visible panel may host preview iframes because
// WebKit can lose their paint and scrolling after visibility:hidden.
function BrowserPanel({ visible, children, preview, ...split }: BrowserPanelProps) {
  return (
    <div style={{ ...styles.splitViewShell, ...(!visible ? styles.filesViewHidden : {}) }}>
      <WorkspaceSplit
        {...split}
        list={children}
        showPreview={visible && !!preview}
        preview={visible ? preview : null}
      />
    </div>
  );
}

const styles = {
  contentArea: { flex: 1, display: 'flex', overflow: 'hidden', minWidth: 0, minHeight: 0, position: 'relative' },
  // ── Desktop split ──
  splitViewShell: { display: 'flex', flex: 1, overflow: 'hidden', minWidth: 0, minHeight: 0 },
  filesViewHidden: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    visibility: 'hidden', opacity: 0, pointerEvents: 'none',
  },
  secondaryView: {
    flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden',
    display: 'flex', flexDirection: 'column',
  },
} satisfies Record<string, React.CSSProperties>;
