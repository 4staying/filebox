import type { FsEntry } from '../api/client';
import type { ResourceStore } from './preview/resources';
import type { ReadingStore } from './preview/reading';

export interface TabInput {
  agentId: string;
  root: string;
  path: string;
  entry: FsEntry;
}

export interface OpenOptions {
  mode?: 'background' | 'other' | 'keep' | 'browse' | 'drop';
  side?: 'left' | 'right';
  line?: number;
}

export interface PreviewTab extends TabInput {
  id: string;
  resourceKey: string;
  title: string;
  pinned: boolean;
  temporary: boolean;
  navigation?: { line: number; seq: number };
}

export interface PreviewGroup {
  id: string;
  tabs: PreviewTab[];
  selectedTabId: string;
}

export interface Layout {
  panes: PreviewGroup[];
  focusedPaneId: string;
  ratio: number;
}

export function selectedTab(layout: Layout) {
  const pane = layout.panes.find(p => p.id === layout.focusedPaneId);
  return pane?.tabs.find(t => t.id === pane.selectedTabId);
}

// A read-only projection and commands with explicit targets. An instance ID
// remains unique for the entire login, even across Agent switches and reopens.
export interface PreviewControls extends Layout {
  resources: ResourceStore;
  reading: ReadingStore;
  agentId?: string;
  registrationId?: string;
  notice: string | null;
  dismissNotice: () => void;
  reportUnavailable: (root: string, path: string, denied: boolean) => void;
  visible: boolean;
  narrow: boolean;
  offline: boolean;
  canReopen: boolean;
  temporaryMode: boolean;
  restoreEnabled: boolean;
  restoreAvailable: boolean;
  splitEnabled: boolean;
  /** Desktop split commands can request more space from the navigator. */
  canSplit: boolean;
  splitRequest: number;
  cacheEnabled: boolean;
  activate: (id: string) => void;
  focus: (paneId: string) => void;
  togglePin: (id: string) => void;
  close: (id: string) => void;
  refresh: (id: string) => void;
  keep: (id: string) => void;
  closeLeft: (id: string) => void;
  closeRight: (id: string) => void;
  closeOthers: (id: string) => void;
  closeAll: (paneId: string) => void;
  move: (id: string, targetPaneId: string, index?: number) => void;
  split: (id: string, side: 'left' | 'right') => void;
  swapPanes: (id: string) => void;
  copy: (id: string) => void;
  reopen: () => void;
  setRatio: (ratio: number) => void;
  setTemporaryMode: (enabled: boolean) => void;
  setRestoreEnabled: (enabled: boolean) => void;
  setSplitEnabled: (enabled: boolean) => void;
  setCacheEnabled: (enabled: boolean) => void;
  clearSaved: () => void;
  collapse: () => void;
  resume: () => void;
  browse: (id: string, input: TabInput) => void;
  navigated: (id: string, seq: number) => void;
  present: (ids: string[], officeCapable: boolean) => void;
}
