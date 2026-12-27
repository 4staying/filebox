import { useCallback, useState } from 'react';
import { MobileTopBar } from './app/MobileTopBar';
import { ProgressToasts } from './app/ProgressToasts';
import { Sidebar } from './app/Sidebar';
import { VersionToast } from './app/VersionToast';
import { WorkspaceContent } from './app/WorkspaceContent';
import { useWorkspaceNavigation } from './app/useWorkspaceNavigation';
import { AboutDialog } from './components/AboutDialog';
import { CollectionPicker } from './components/CollectionPicker';
import { dismissPreviewPopup } from './components/previewPopups';
import { Login } from './components/Login';
import { PwaInstallGuideDialog } from './components/PwaInstallGuideDialog';
import { WorkspaceSearch } from './components/WorkspaceSearch';
import { HEALTH_EVENTS, useSse } from './state/events';
import { useHealth } from './state/health';
import { useSession } from './state/session';
import { workspaceScopes } from './state/sessionScope';
import type { WorkspacePreview } from './app/navigation';
import { useIsMobile } from './state/useIsMobile';
import { useMobileBackHandler } from './state/useMobileBackHandler';
import { usePwaInstall } from './state/usePwaInstall';
import { c, font } from './theme';

export default function App() {
  const { loggedIn, loggingOut, login, logout } = useSession();
  const { health, agents, confirmedAgents, error: healthError, invalidate } = useHealth(loggedIn === true);
  const isMobile = useIsMobile();
  const pwaInstall = usePwaInstall();
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [collectionPicker, setCollectionPicker] = useState<{
    owner: WorkspacePreview['openFile'];
    scope?: string;
    root: string;
    path: string;
    anchor?: HTMLElement | null;
    point?: { x: number; y: number } | null;
  } | null>(null);
  const { location, preview, drawer, search, browser, openPin, openTransfer } =
    useWorkspaceNavigation(agents, isMobile, confirmedAgents, loggedIn, !!healthError);
  const { selectedAgent, view } = location;
  const { showMobilePreview, tabs: previewTabs } = preview;
  const version = health?.hub.version;
  // The file intent changes with the login, Agent registration or root map.
  // Drop a stale picker before it can submit its old path to a new target.
  const owner = preview.openFile;
  const scope = workspaceScopes.get(confirmedAgents);
  if (collectionPicker && (!loggedIn || loggingOut || !selectedAgent ||
      collectionPicker.owner !== owner || collectionPicker.scope !== scope)) {
    setCollectionPicker(null);
  }

  useSse(({ event }) => {
    if (HEALTH_EVENTS.has(event)) void invalidate();
    if (event === 'sync_required') previewTabs.resources.revalidate(true);
  }, loggedIn === true);

  function handleInstallApp() {
    if (pwaInstall.canInstall) {
      void pwaInstall.promptInstall();
    } else if (pwaInstall.installGuide) {
      setInstallGuideOpen(true);
    }
  }
  const onInstall = pwaInstall.canOfferInstall ? handleInstallApp : undefined;
  const activeGuide = installGuideOpen ? pwaInstall.installGuide : null;
  const closeGuide = () => setInstallGuideOpen(false);
  const closeAbout = () => setAboutOpen(false);
  const openCollectionPicker = useCallback(
    (root: string, path: string, anchor?: HTMLElement | null, point?: { x: number; y: number } | null) => {
      const nextAnchor = anchor ?? null;
      setCollectionPicker((prev) => (
        prev
        && prev.root === root
        && prev.path === path
        && nextAnchor !== null
        && prev.anchor === nextAnchor
          ? null
          : { owner, scope, root, path, anchor: nextAnchor, point: point ?? null }
      ));
    },
    [owner, scope],
  );
  const closeCollectionPicker = useCallback(() => {
    setCollectionPicker(null);
  }, []);

  // One ordered list defines both the history guard depth and what Back closes.
  const layers: Array<() => void> = [];
  if (activeGuide) layers.push(closeGuide);
  if (loggedIn) {
    if (aboutOpen) layers.push(closeAbout);
    if (collectionPicker) layers.push(closeCollectionPicker);
    if (search.open) layers.push(search.close);
    if (drawer.open) layers.push(drawer.close);
    if (showMobilePreview) layers.push(previewTabs.collapse);
  }
  const back = () => {
    if (layers[0] === previewTabs.collapse && dismissPreviewPopup()) return;
    layers[0]?.();
  };
  useMobileBackHandler(isMobile, layers.length, back);

  if (loggingOut) return <div style={styles.loading} role="status">Signing out…</div>;
  if (loggedIn === null) return <div style={styles.loading}>Loading...</div>;
  const guide = <PwaInstallGuideDialog guide={activeGuide} onClose={closeGuide} />;
  if (!loggedIn) {
    return (
      <>
        <Login onLogin={login} onInstallApp={onInstall} />
        {guide}
      </>
    );
  }

  return (
    <div style={styles.app}>
      <Sidebar
        isMobile={isMobile}
        agents={agents}
        location={location}
        drawer={drawer}
        searchOpen={search.open}
        onToggleSearch={search.toggle}
        onOpenPin={openPin}
        onRefresh={invalidate}
        version={version}
        onAbout={() => setAboutOpen(true)}
        onInstall={onInstall}
        logout={logout}
      />
      <div style={isMobile ? styles.mainMobile : styles.main}>
        {isMobile && (
          <MobileTopBar
            selectedAgent={selectedAgent}
            view={view}
            onMenu={drawer.show}
            onSearch={search.show}
            onBack={showMobilePreview ? back : undefined}
            onInstall={pwaInstall.canInstall ? handleInstallApp : undefined}
          />
        )}
        <WorkspaceContent
          agents={agents}
          confirmedAgents={confirmedAgents}
          isMobile={isMobile}
          location={location}
          browser={browser}
          preview={preview}
          search={search}
          onOpenSidebar={drawer.show}
          onOpenTransfer={openTransfer}
          pickerOpen={!!collectionPicker}
          previewPickerOpen={collectionPicker?.anchor?.dataset.collectionTrigger === 'preview'}
          onAddToCollection={openCollectionPicker}
          onRefresh={invalidate}
        />
      </div>

      {/* Keep the search mounted so closing the panel does not cancel long scans. */}
      {selectedAgent && (
        <WorkspaceSearch
          key={selectedAgent.id}
          isMobile={isMobile}
          open={search.open}
          agent={selectedAgent}
          initialRoot={browser.selectedRoot}
          onOpenFile={browser.revealFolder}
          onPreviewFile={search.previewHit}
          onClose={search.close}
        />
      )}
      {collectionPicker && selectedAgent && (
        <CollectionPicker
          agent={selectedAgent}
          target={{ root: collectionPicker.root, path: collectionPicker.path }}
          anchorEl={collectionPicker.anchor}
          anchorPoint={collectionPicker.point}
          onClose={closeCollectionPicker}
          onChanged={invalidate}
        />
      )}
      <ProgressToasts />
      {version && <VersionToast version={version} hidden={isMobile && drawer.open} />}
      <AboutDialog
        open={aboutOpen}
        health={health}
        agents={agents}
        healthError={healthError}
        isLikelyDev={isLocalDevHost()}
        onClose={closeAbout}
      />
      {guide}
    </div>
  );
}

// The API does not expose dev mode. This is only a hint for the About dialog.
function isLocalDevHost() {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  return window.location.protocol !== 'https:' && isLoopback;
}

const styles = {
  loading: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    height: '100%', background: c.bg, color: c.textMuted,
    fontFamily: font.sans,
  },
  app: {
    display: 'flex', height: '100%', background: c.bg, color: c.text,
    fontFamily: font.sans, position: 'relative', overflow: 'hidden',
  },
  main: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 },
  mainMobile: {
    flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden',
    paddingBottom: 'env(safe-area-inset-bottom, 0px)', boxSizing: 'border-box',
  },
} satisfies Record<string, React.CSSProperties>;
