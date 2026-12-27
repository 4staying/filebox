import type { AgentInfo } from '../../api/client';
import { sha256 } from '../../lib/pow';
import { rootIdentity } from '../rootIdentity';
import type { PreviewGroup, PreviewTab } from '../previewTabs';
import { emptyWorkspace, type Workspace } from './model';
import { compactReading, type ReadingStore } from './reading';

export type PreviewAgent = Pick<AgentInfo, 'id' | 'registration_id' | 'roots'>;

const KEY = 'filebox.preview.v1';
const PREFIX = KEY + '.agent.';
const MAX_CHARS = 512 * 1024;
const MAX_TABS = 200;

export function resourceKey(agent: PreviewAgent, root: string, path: string) {
  return JSON.stringify([rootIdentity(agent.id, agent.roots, root), path]);
}

// The storage record needs to detect a remap but never needs the absolute
// remote directory. This fingerprint isn't a credential or an access check.
function mapping(scope: string, agent: PreviewAgent, root: string) {
  const bytes = new TextEncoder().encode(scope + rootIdentity(agent.id, agent.roots, root));
  return Array.from(sha256(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

export function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 4096 && path.startsWith('/') &&
    !path.includes('\0') && !path.slice(1).split('/').some(p => !p || p === '..' || p === '.');
}

export function discardSavedAgent(id: string) {
  try { sessionStorage.removeItem(PREFIX + id); } catch { /* Storage blocked. */ }
}

export function clearSavedWorkspaces() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key === KEY || key?.startsWith(PREFIX)) sessionStorage.removeItem(key);
    }
  } catch { /* Memory-only mode. */ }
}

export function savedFor(scope: string | null) {
  try {
    if (scope && sessionStorage.getItem(KEY) === scope) return true;
    clearSavedWorkspaces();
  } catch { /* Storage blocked. */ }
  return false;
}

export function enableSaving(scope: string) {
  try {
    sessionStorage.setItem(KEY, scope);
    return true;
  } catch { return false; }
}

export function persist(scope: string, agent: PreviewAgent, state: Workspace, reading: ReadingStore) {
  const key = PREFIX + agent.id;
  try {
    const panes = state.panes.map(pane => {
      const tabs = pane.tabs.filter(t => !t.temporary);
      return {
        id: pane.id,
        selected: Math.max(0, tabs.findIndex(t => t.id === pane.selectedTabId)),
        tabs: tabs.map(t => ({
          root: t.root, path: t.path, pinned: t.pinned, mapping: mapping(scope, agent, t.root),
          anchor: compactReading(reading.snapshot(t.id)),
        })),
      };
    }).filter(pane => pane.tabs.length);
    if (!panes.length) {
      sessionStorage.removeItem(key);
      return true;
    }
    const focus = panes.find(p => p.id === state.focusedPaneId)?.id ?? panes[0].id;
    const data = JSON.stringify({ v: 1, scope, focus, ratio: state.ratio, panes });
    if (data.length > MAX_CHARS || panes.some(p => p.tabs.length > MAX_TABS)) return false;
    sessionStorage.setItem(key, data);
    return true;
  } catch { return false; }
}

export function restore(scope: string, agent: PreviewAgent, reading: ReadingStore, nextId: () => string): Workspace {
  const key = PREFIX + agent.id;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return emptyWorkspace();
    if (raw.length > MAX_CHARS) throw Error();
    const data = JSON.parse(raw);
    if (data.v !== 1 || data.scope !== scope || !Number.isFinite(data.ratio) || data.ratio < 0.15 ||
      data.ratio > 0.85 || !Array.isArray(data.panes) || !data.panes.length || data.panes.length > 2) throw Error();
    let pruned = false;
    const seen = new Set<string>();
    const panes: PreviewGroup[] = [];
    const anchors = new Map<string, unknown>();
    for (const group of data.panes) {
      if (!['left', 'right'].includes(group.id) || seen.has(group.id) || !Array.isArray(group.tabs) ||
          !group.tabs.length || group.tabs.length > MAX_TABS || !Number.isInteger(group.selected) ||
          group.selected < 0 || group.selected >= group.tabs.length) throw Error();
      seen.add(group.id);
      const tabs: PreviewTab[] = [];
      let selectedTabId = '';
      for (const [i, item] of group.tabs.entries()) {
        const { root, path, pinned } = item;
        if (typeof root !== 'string' || !validPath(path) || typeof pinned !== 'boolean') throw Error();
        if (!agent.roots.some(r => r.name === root && r.enabled) || mapping(scope, agent, root) !== item.mapping) {
          pruned = true;
          continue;
        }
        const id = nextId();
        const title = path.split('/').pop()!;
        tabs.push({
          id, title, agentId: agent.id, root, path, pinned, temporary: false,
          resourceKey: resourceKey(agent, root, path),
          entry: { entry_type: 'file', name: title, denied: false, size: null, modified: null },
        });
        if (i === group.selected) selectedTabId = id;
        anchors.set(id, item.anchor);
      }
      if (tabs.length) panes.push({ id: group.id, tabs, selectedTabId: selectedTabId || tabs[0].id });
    }
    if (!seen.has(data.focus)) throw Error();
    for (const [id, value] of anchors) reading.restore(id, compactReading(value));
    const focusedPaneId = panes.find(p => p.id === data.focus)?.id ?? panes[0]?.id ?? '';
    const layout = { panes, focusedPaneId, closed: [], ratio: data.ratio };
    // Remove revoked paths now, even if the user leaves without another edit.
    if (pruned && !persist(scope, agent, layout, reading)) sessionStorage.removeItem(key);
    return layout;
  } catch {
    try { sessionStorage.removeItem(key); } catch { /* ignore */ }
    return emptyWorkspace();
  }
}
