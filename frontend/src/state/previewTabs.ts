import type { FsEntry } from '../api/client';

export interface PreviewTab {
  id: string;
  agentId: string;
  root: string;
  path: string;
  entry: FsEntry;
  /** Visible tab title — the file's basename. */
  title: string;
  /** Refresh generation — bumped to force the preview body to remount. */
  rev: number;
  /**
   * User opt-in: keep this tab's viewer state when inactive (DOM park for
   * HTML/PDF/Office; registry restore for light types — see
   * previewKeepAlive / PreviewWorkspace). Unpinned tabs mount nothing
   * while inactive and do not retain viewer state.
   */
  pinned: boolean;
}

export interface TabInput {
  agentId: string;
  root: string;
  path: string;
  entry: FsEntry;
  /**
   * Force a remount of the preview body when the file already has a tab
   * (re-fetch content). Only "explicitly look again" intents set this —
   * currently the search pane's "Open in preview" action. Plain file-list
   * clicks keep the old no-refresh semantics so an already-open viewer
   * (PDF page, image zoom, scroll position) is never reset by a click.
   */
  refresh?: boolean;
}

// Public controls shared by preview hosts. Opening files and invalidating
// roots belong to the workspace and are deliberately absent here.
export interface PreviewControls {
  tabs: PreviewTab[];
  activeTabId: string | null;
  activeTab: PreviewTab | null;
  /** Replace the active tab's contents in-place (used by arrow navigation). */
  replaceActive: (input: TabInput) => void;
  /** Activate a tab by id. */
  activate: (tabId: string) => void;
  /** Bump a tab's refresh generation so its preview body remounts. */
  refresh: (tabId: string) => void;
  /** Pin/unpin a tab: pinned tabs keep viewer state when inactive. */
  togglePin: (tabId: string) => void;
  /** Close a tab by id; if it was active, activate the nearest neighbor. */
  close: (tabId: string) => void;
  /** Close every tab. */
  closeAll: () => void;
  /** Close every tab before the referenced tab. */
  closeLeft: (tabId: string) => void;
  /** Close every tab after the referenced tab. */
  closeRight: (tabId: string) => void;
}
