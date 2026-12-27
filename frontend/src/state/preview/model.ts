import type { Layout, OpenOptions, PreviewGroup, PreviewTab } from '../previewTabs';

interface Closed {
  tab: PreviewTab;
  paneId: string;
  index: number;
  side: number;
}
export interface Workspace extends Layout {
  closed: Closed[];
}
export const emptyWorkspace = (): Workspace => ({ panes: [], focusedPaneId: '', ratio: 0.5, closed: [] });

export type Command =
  | { type: 'open'; tab: PreviewTab; mode?: OpenOptions['mode']; side?: OpenOptions['side']; target?: string }
  | { type: 'focus'; paneId: string }
  | { type: 'ratio'; ratio: number }
  | { type: 'prune'; valid: (tab: PreviewTab) => boolean }
  | { type: 'reopen'; newId: string }
  | { type: 'bulk'; paneId: string; side: 'left' | 'right' | 'others' | 'all'; id?: string }
  | { type: 'copy'; id: string; newId: string; side?: 'left' | 'right' }
  | { type: 'move'; id: string; paneId: string; index?: number; side?: 'left' | 'right' }
  | { type: 'swapPanes'; id: string }
  | { type: 'navigated'; id: string; seq: number }
  | { type: 'activate' | 'pin' | 'keep' | 'close'; id: string };

export function owner(state: Layout, id: string) {
  return state.panes.find(pane => pane.tabs.some(t => t.id === id));
}

function without(pane: PreviewGroup, drop: (tab: PreviewTab, index: number) => boolean) {
  const selected = pane.tabs.findIndex(t => t.id === pane.selectedTabId);
  let distance = Infinity;
  let selectedTabId = '';
  const tabs = pane.tabs.filter((t, i) => {
    if (drop(t, i)) return false;
    // Left to right with <= makes a tie prefer the right neighbour.
    if (Math.abs(i - selected) <= distance) {
      distance = Math.abs(i - selected);
      selectedTabId = t.id;
    }
    return true;
  });
  return tabs.length === pane.tabs.length ? pane : { ...pane, tabs, selectedTabId };
}

function remove(state: Workspace, drop: (tab: PreviewTab) => boolean, remember: boolean) {
  const closed: Closed[] = [];
  const panes = state.panes.map((pane, side) => without(pane, (tab, index) => {
    if (!drop(tab)) return false;
    if (remember && !tab.temporary) closed.push({ tab, paneId: pane.id, index, side });
    return true;
  })).filter(p => p.tabs.length);
  const history = remember ? [...closed.reverse(), ...state.closed].slice(0, 20)
    : state.closed.filter(c => !drop(c.tab));
  if (panes.every((p, i) => state.panes[i] === p) && panes.length === state.panes.length &&
      history.length === state.closed.length) return state;
  const focusedPaneId = panes.some(p => p.id === state.focusedPaneId) ? state.focusedPaneId : panes[0]?.id ?? '';
  return { ...state, panes, focusedPaneId, closed: history };
}

function put(state: Workspace, paneId: string, tab: PreviewTab, index?: number, background = false, side = 1) {
  const panes = [...state.panes];
  const at = panes.findIndex(p => p.id === paneId);
  if (at < 0) {
    if (panes.length >= 2) return state;
    panes.splice(side, 0, { id: paneId, tabs: [tab], selectedTabId: tab.id });
  } else {
    const pane = panes[at];
    const tabs = pane.tabs.slice();
    tabs.splice(Math.max(0, index ?? tabs.length), 0, tab);
    panes[at] = { id: paneId, tabs, selectedTabId: background ? pane.selectedTabId : tab.id };
  }
  return { ...state, panes, focusedPaneId: background && state.panes.length ? state.focusedPaneId : paneId };
}

function update(state: Workspace, pane: PreviewGroup, tab: PreviewTab, select = false) {
  const selectedTabId = select ? tab.id : pane.selectedTabId;
  const focusedPaneId = select ? pane.id : state.focusedPaneId;
  if (selectedTabId === pane.selectedTabId && focusedPaneId === state.focusedPaneId && pane.tabs.includes(tab)) {
    return state;
  }
  const tabs = pane.tabs.map(t => t.id === tab.id ? tab : t);
  return { ...state, focusedPaneId, panes: state.panes.map(p => p === pane ? { ...pane, tabs, selectedTabId } : p) };
}

const opposite = (id: string) => id === 'left' ? 'right' : 'left';

function open(state: Workspace, cmd: Extract<Command, { type: 'open' }>) {
  const { tab, mode, target } = cmd;
  const focused = state.panes.find(p => p.id === state.focusedPaneId);
  if (target && focused?.selectedTabId !== target) return state;
  const other = mode === 'other' && !!focused;
  // Left/right refer to physical positions. The only remaining pane after
  // closing the original left pane can itself have the logical ID 'right'.
  const drop = mode === 'drop';
  const first = state.panes[0]?.id ?? 'left';
  const paneId = drop ? (cmd.side === 'right' ? opposite(first) : first)
    : other ? opposite(focused.id) : focused?.id ?? 'left';
  const pane = state.panes.find(p => p.id === paneId);
  const match = (t: PreviewTab) => t.resourceKey === tab.resourceKey;
  const existing = pane?.tabs.find(match) ?? (!other && !drop && state.panes.flatMap(p => p.tabs).find(match));
  if (existing) {
    if (mode === 'background') return state;
    const changed = tab.navigation || (mode === 'keep' && existing.temporary)
      ? { ...existing, temporary: mode === 'keep' ? false : existing.temporary, navigation: tab.navigation }
      : existing;
    return update(state, owner(state, existing.id)!, changed, true);
  }
  if (!pane || mode === 'background') return put(state, paneId, tab, undefined, mode === 'background');
  const current = pane.tabs.find(t => t.id === pane.selectedTabId)!;
  const browse = mode === 'browse';
  const temporary = browse ? current.temporary || current.pinned : tab.temporary;
  const replace = browse && !current.pinned ? current : temporary && pane.tabs.find(t => t.temporary);
  const next = { ...tab, temporary };
  if (!replace) return put(state, paneId, next);
  const tabs = pane.tabs.map(t => t === replace ? next : t);
  return { ...state, panes: state.panes.map(p => p === pane ? { ...p, tabs, selectedTabId: tab.id } : p) };
}

// All IDs, sequence numbers and policy decisions are supplied by the caller.
// No intermediate selection, unowned instance or empty group is published.
export function transition(state: Workspace, cmd: Command): Workspace {
  const next = applyCommand(state, cmd);
  if (next.panes === state.panes) return next;
  // A pending search jump belongs to the active view. Moving a selected
  // instance keeps the jump, switching away cancels it before a later reopen.
  let cleared = false;
  const panes = next.panes.map(pane => {
    if (!pane.tabs.some(t => t.navigation && t.id !== pane.selectedTabId)) return pane;
    cleared = true;
    return { ...pane, tabs: pane.tabs.map(t => t.navigation && t.id !== pane.selectedTabId
      ? { ...t, navigation: undefined } : t) };
  });
  return cleared ? { ...next, panes } : next;
}

function applyCommand(state: Workspace, cmd: Command): Workspace {
  switch (cmd.type) {
    case 'open': return open(state, cmd);
    case 'focus': return state.focusedPaneId !== cmd.paneId && state.panes.some(p => p.id === cmd.paneId)
      ? { ...state, focusedPaneId: cmd.paneId } : state;
    case 'ratio': return Number.isFinite(cmd.ratio)
      ? { ...state, ratio: Math.max(0.15, Math.min(0.85, cmd.ratio)) } : state;
    case 'prune': return remove(state, tab => !cmd.valid(tab), false);
    case 'reopen': {
      const item = state.closed[0];
      if (!item) return state;
      return put({ ...state, closed: state.closed.slice(1) }, item.paneId,
        { ...item.tab, id: cmd.newId, navigation: undefined }, item.index, false, item.side);
    }
    case 'bulk': {
      const pane = state.panes.find(p => p.id === cmd.paneId);
      if (!pane) return state;
      const anchor = pane.tabs.findIndex(t => t.id === cmd.id);
      if (anchor < 0 && cmd.side !== 'all') return state;
      const drop = new Set(pane.tabs.filter((t, i) => !t.pinned && (
        cmd.side === 'all' || (cmd.side === 'left' ? i < anchor : cmd.side === 'right' ? i > anchor : i !== anchor)
      )));
      return remove(state, t => drop.has(t), true);
    }
  }
  const pane = owner(state, cmd.id);
  if (!pane) return state;
  const tab = pane.tabs.find(t => t.id === cmd.id)!;
  switch (cmd.type) {
    case 'activate': return update(state, pane, tab, true);
    case 'close': return remove(state, t => t === tab, true);
    case 'keep': return tab.temporary ? update(state, pane, { ...tab, temporary: false }) : state;
    case 'pin': return update(state, pane, { ...tab, pinned: !tab.pinned, temporary: false });
    case 'navigated': return tab.navigation?.seq === cmd.seq
      ? update(state, pane, { ...tab, navigation: undefined }) : state;
    case 'copy': return put(state, opposite(pane.id), {
      ...tab, id: cmd.newId, pinned: false, temporary: false, navigation: undefined,
    }, undefined, false, cmd.side === 'left' ? 0 : 1);
    case 'swapPanes': {
      if (state.panes.length !== 2 || pane.selectedTabId !== tab.id) return state;
      // Preserve instance identity, the divider and both selection histories.
      return { ...state, panes: [state.panes[1], state.panes[0]], focusedPaneId: pane.id };
    }
    case 'move': {
      const target = cmd.paneId === 'other' ? opposite(pane.id) : cmd.paneId;
      if (target !== 'left' && target !== 'right') return state;
      if (target === pane.id) {
        const tabs = pane.tabs.filter(t => t !== tab);
        tabs.splice(Math.max(0, cmd.index ?? tabs.length), 0, tab);
        return { ...state, panes: state.panes.map(p => p === pane ? { ...pane, tabs } : p) };
      }
      if (state.panes.length === 1 && pane.tabs.length === 1) return state;
      const panes = state.panes.map(p => p === pane ? without(p, t => t === tab) : p).filter(p => p.tabs.length);
      return put({ ...state, panes }, target, tab.temporary ? { ...tab, temporary: false } : tab,
        cmd.index, false, cmd.side === 'left' ? 0 : 1);
    }
  }
}
