import type { AgentInfo, FsEntry } from '../api/client';
import type { PreviewControls, OpenOptions } from '../state/previewTabs';
import type { View } from './views';

// Public navigation contracts. Components receive the capabilities they use,
// without importing the coordinator or its state setters.
export interface WorkspaceLocation {
  selectedAgent: AgentInfo | null;
  view: View;
  /** Bumps when the user explicitly clicks the already-active view in Sidebar. */
  sameViewTick: number;
  selectAgent: (id: string) => void;
  navigate: (view: View) => void;
}

export interface FolderNavigation {
  selectedRoot: string | null;
  currentPath: string;
  applyNav: (root: string, path: string) => void;
  switchRoot: (root: string) => void;
  revealFolder: (root: string, path: string) => void;
  explorerLocate: { nonce: number } | null;
}

export interface WorkspacePreview {
  tabs: PreviewControls;
  showMobilePreview: boolean;
  openFile: (root: string, path: string, entry: FsEntry, opts?: OpenOptions) => void;
}

export interface PanelControls {
  open: boolean;
  show: () => void;
  close: () => void;
}

export interface SearchControls extends PanelControls {
  toggle: () => void;
  previewHit: (root: string, path: string, line?: number | null) => void;
}
