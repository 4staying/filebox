import { useEffect, useState } from 'react';
import { patchRoot, type AgentInfo } from '../api/client';
import { BackendList } from '../components/BackendList';
import { PinnedFolders } from '../components/PinnedFolders';
import {
  IconActivity, IconAudit, IconBrandMark, IconChevronLeft, IconClose, IconDownload, IconLogout,
} from '../components/icons';
import { c } from '../theme';
import { SIDEBAR_W_COLLAPSED, SIDEBAR_W_EXPANDED, SIDEBAR_WIDTH_MS, styles } from './sidebarStyles';
import type { PanelControls, WorkspaceLocation } from './navigation';
import { supportsSessionManager, supportsTransfer, workspaceItems } from './views';

interface Props {
  isMobile: boolean;
  agents: AgentInfo[];
  location: WorkspaceLocation;
  drawer: PanelControls;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onOpenPin: (root: string, path: string) => void;
  onRefresh: () => void;
  version?: string;
  onAbout: () => void;
  onInstall?: () => void;
  logout: () => void;
}

export function Sidebar({
  isMobile, agents, location, drawer, searchOpen, onToggleSearch, onOpenPin,
  onRefresh, version, onAbout, onInstall, logout,
}: Props) {
  const { selectedAgent, selectAgent, view, navigate } = location;
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('filebox.sidebarCollapsed') === '1'; }
    catch { return false; }
  });
  const [animating, setAnimating] = useState(false);
  const collapsed = !isMobile && sidebarCollapsed;

  useEffect(() => {
    try { localStorage.setItem('filebox.sidebarCollapsed', sidebarCollapsed ? '1' : '0'); }
    catch { /* ignore */ }
  }, [sidebarCollapsed]);

  // Only the absolute panel animates. The spacer shrinks immediately and grows
  // after transitionend, keeping virtual lists and PDFs out of per-frame layout.
  const spacerWidth = collapsed || animating ? SIDEBAR_W_COLLAPSED : SIDEBAR_W_EXPANDED;
  useEffect(() => {
    if (!animating) return;
    document.body.classList.add('sidebar-resizing');
    // Re-arm on reversal in case the browser skips transitionend.
    const timer = window.setTimeout(() => setAnimating(false), SIDEBAR_WIDTH_MS + 80);
    return () => {
      window.clearTimeout(timer);
      document.body.classList.remove('sidebar-resizing');
    };
  }, [animating, sidebarCollapsed]);

  function toggleSidebarCollapsed() {
    setAnimating(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    setSidebarCollapsed(previous => !previous);
  }

  async function unpin(agentId: string, root: string, path: string) {
    try {
      // Apply a delta so concurrent changes from other tabs survive.
      await patchRoot(agentId, root, { pin_remove: path });
      onRefresh();
      return true;
    } catch {
      return false; // PinnedFolders displays the error.
    }
  }

  const navItems = workspaceItems.filter(item =>
    (item.id !== 'transfer' || supportsTransfer(selectedAgent))
    && (item.id !== 'sessions' || supportsSessionManager(selectedAgent)));
  const hasPins = selectedAgent?.roots.some(root => root.enabled && root.pinned_folders.length > 0);
  const sectionStyle = collapsed
    ? styles.sidebarSectionCollapsed
    : isMobile ? styles.sidebarSectionMobile : styles.sidebarSection;

  const sidebarContent = (
    <>
      <div
        style={collapsed
          ? styles.sidebarHeaderCollapsed
          : { ...styles.sidebarHeader, ...(isMobile ? styles.sidebarHeaderMobile : styles.sidebarHeaderCompact) }}
      >
        {collapsed ? (
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            style={styles.collapseToggleCollapsed}
            title="Expand sidebar"
            aria-label="Expand sidebar"
          >
            <span style={styles.brandMark}><IconBrandMark style={{ width: 34, height: 34 }} /></span>
          </button>
        ) : (
          <>
            <div style={styles.brandRow}>
              <span style={styles.brandMark}>
                <IconBrandMark style={isMobile ? { width: 40, height: 40 } : { width: 36, height: 36 }} />
              </span>
              <span style={styles.logo}>filebox</span>
            </div>
            {isMobile ? (
              <button
                type="button"
                onClick={drawer.close}
                style={styles.headerIconBtn}
                title="Close menu"
                aria-label="Close menu"
              >
                <IconClose />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                style={styles.headerIconBtn}
                title="Collapse sidebar"
                aria-label="Collapse sidebar"
              >
                <IconChevronLeft />
              </button>
            )}
          </>
        )}
      </div>
      {/* Only the middle scrolls so the footer stays reachable on short screens. */}
      <div style={styles.sidebarScroll}>
        <div style={sectionStyle}>
          {!collapsed && <div style={styles.sectionHeader}>Agents</div>}
          <BackendList
            agents={agents}
            selectedId={selectedAgent?.id ?? null}
            onSelect={selectAgent}
            collapsed={collapsed}
            compact={!isMobile}
          />
        </div>

        {selectedAgent && (
          <>
            {!collapsed && <div style={styles.sectionRule} aria-hidden />}
            <div style={sectionStyle}>
              {!collapsed && <div style={styles.sectionHeader}>Workspace</div>}
              <div style={collapsed ? styles.navCollapsed : styles.nav}>
                {navItems.map(({ id, label, Icon }) => (
                  <SidebarNavButton
                    key={id}
                    label={label}
                    Icon={Icon}
                    active={id === 'search' ? searchOpen : view === id}
                    collapsed={collapsed}
                    onClick={id === 'search' ? onToggleSearch : () => navigate(id)}
                  />
                ))}
              </div>
            </div>
          </>
        )}

        {selectedAgent && hasPins && (
          <>
            {!collapsed && <div style={styles.sectionRule} aria-hidden />}
            <div style={sectionStyle}>
              {!collapsed && <div style={styles.sectionHeader}>Pinned</div>}
              <PinnedFolders
                agent={selectedAgent}
                collapsed={collapsed}
                onNavigate={onOpenPin}
                onUnpin={(root, path) => unpin(selectedAgent.id, root, path)}
              />
            </div>
          </>
        )}

        {/* Hub-level section: activity and login history are available even when no
            agent is selected (it lives on the hub, not on an agent). */}
        <>
          {!collapsed && <div style={styles.sectionRule} aria-hidden />}
          <div style={sectionStyle}>
            {!collapsed && <div style={styles.sectionHeader}>Hub</div>}
            <div style={collapsed ? styles.navCollapsed : styles.nav}>
              <SidebarNavButton
                label="Activity"
                Icon={IconActivity}
                active={view === 'activity'}
                collapsed={collapsed}
                onClick={() => navigate('activity')}
              />
              <SidebarNavButton
                label="Audit"
                Icon={IconAudit}
                active={view === 'audit'}
                collapsed={collapsed}
                onClick={() => navigate('audit')}
              />
              {onInstall && (
                <SidebarNavButton
                  label="Install app"
                  Icon={IconDownload}
                  active={false}
                  collapsed={collapsed}
                  onClick={() => {
                    if (isMobile) drawer.close();
                    onInstall();
                  }}
                />
              )}
            </div>
          </div>
        </>
        <div style={{ flex: 1 }} />
      </div>

      {/* System strip: version is telemetry; sign-out is utility — not CTAs. */}
      <div style={collapsed ? styles.sidebarFooterCollapsed : styles.sidebarFooter}>
        {!collapsed ? (
          <div style={styles.footerStrip}>
            {version ? (
              <button
                type="button"
                onClick={onAbout}
                title="About filebox"
                style={styles.aboutEntry}
              >
                <span style={styles.aboutVersion}>v{version}</span>
              </button>
            ) : (
              <span />
            )}
            <SidebarLogoutButton collapsed={false} onClick={logout} />
          </div>
        ) : (
          <>
            {version && (
              <button
                type="button"
                onClick={onAbout}
                title={`About filebox v${version}`}
                style={styles.aboutEntryCollapsed}
              >
                <span style={styles.aboutVersionCollapsed}>
                  {version.split('.').slice(0, 2).join('.')}
                </span>
              </button>
            )}
            <SidebarLogoutButton collapsed onClick={logout} />
          </>
        )}
      </div>
    </>
  );

  if (isMobile) {
    return (
      <>
        {drawer.open && <div style={styles.overlay} onClick={drawer.close} aria-hidden />}
        <div
          style={{
            ...styles.sidebarExpanded,
            ...styles.sidebarDrawer,
            // translate3d keeps the drawer on the compositor; no main reflow.
            transform: drawer.open ? 'translate3d(0,0,0)' : 'translate3d(-100%,0,0)',
            // Hint only while the drawer is on-screen or mid-gesture.
            willChange: drawer.open ? 'transform' : 'auto',
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
          aria-hidden={!drawer.open}
        >
          {sidebarContent}
        </div>
      </>
    );
  }

  return (
    <div style={{ ...styles.sidebarSlot, width: spacerWidth }}>
      <div
        className="filebox-sidebar-panel"
        style={{
          ...styles.sidebarPanel,
          width: collapsed ? SIDEBAR_W_COLLAPSED : SIDEBAR_W_EXPANDED,
          willChange: animating ? 'width' : 'auto',
          ...(animating && !collapsed ? styles.sidebarPanelOverlaying : null),
        }}
        onTransitionEnd={event => {
          if (event.target === event.currentTarget && event.propertyName === 'width') setAnimating(false);
        }}
      >
        {sidebarContent}
      </div>
    </div>
  );
}

function SidebarNavButton({
  label,
  Icon,
  active,
  collapsed,
  onClick,
}: {
  label: string;
  Icon: (p: { style?: React.CSSProperties }) => React.ReactElement;
  active: boolean;
  collapsed: boolean;
  onClick: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const base = collapsed ? styles.navBtnCollapsed : styles.navBtn;
  const state = active
    ? (collapsed ? styles.navBtnCollapsedActive : styles.navBtnActive)
    : hovered
      ? (collapsed ? styles.navBtnCollapsedHover : styles.navBtnHover)
      : null;
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-current={active ? 'page' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ ...base, ...state }}
    >
      {!collapsed && (
        <span
          style={{
            ...styles.navRail,
            background: active ? c.accent : 'transparent',
          }}
        />
      )}
      <span style={{ ...styles.navIcon, ...(active ? styles.navIconActive : null) }}>
        <Icon />
      </span>
      {!collapsed && <span style={styles.navLabel}>{label}</span>}
    </button>
  );
}

function SidebarLogoutButton({
  collapsed,
  onClick,
}: {
  collapsed: boolean;
  onClick: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const base = collapsed ? styles.logoutBtnCollapsed : styles.logoutBtn;
  return (
    <button
      type="button"
      onClick={onClick}
      title="Sign out"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        ...base,
        ...(hovered ? (collapsed ? styles.logoutBtnCollapsedHover : styles.logoutBtnHover) : null),
      }}
    >
      <IconLogout />
      {!collapsed && <span>Sign out</span>}
    </button>
  );
}
