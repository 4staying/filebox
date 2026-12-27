import type { AgentInfo } from '../../api/client';
import type { PreviewControls, PreviewTab, TabInput, OpenOptions } from '../previewTabs';
import { selectedTab } from '../previewTabs';
import { rootMappings } from '../rootIdentity';
import { emptyWorkspace, owner, transition, type Command, type Workspace } from './model';
import { ReadingStore, type ReadingSnapshot } from './reading';
import { ResourceStore } from './resources';
import {
  clearSavedWorkspaces, discardSavedAgent, enableSaving, persist, resourceKey, restore, savedFor, validPath,
  type PreviewAgent,
} from './persistence';

const previewAgent = ({ id, roots, registration_id }: AgentInfo): PreviewAgent => ({ id, roots, registration_id });
const tabsOf = (state: Workspace) => state.panes.flatMap(p => p.tabs);
const valid = (agent: PreviewAgent, t: PreviewTab) => agent.id === t.agentId &&
  agent.roots.some(r => r.enabled && r.name === t.root) && t.resourceKey === resourceKey(agent, t.root, t.path);

interface Desk {
  agent: PreviewAgent;
  memoryOnly?: boolean;
  layout: Workspace;
  hidden: boolean;
}

export class PreviewController {
  readonly reading = new ReadingStore();
  private revoke = (key: string) => {
    if (this.current?.layout.panes.some(p => p.tabs.some(t => t.resourceKey === key))) {
      this.notice = 'Access denied. The affected previews have been closed.';
    }
    this.dispatch({ type: 'prune', valid: t => t.resourceKey !== key });
  };
  readonly resources = new ResourceStore(this.revoke);
  private reportUnavailable: PreviewControls['reportUnavailable'] = () => {};

  private bindReports(desk: Desk) {
    const report: PreviewControls['reportUnavailable'] = (root, path, denied) => {
      if (this.current !== desk || this.reportUnavailable !== report || this.session.aborted) return;
      const key = resourceKey(desk.agent, root, path);
      if (denied) this.revoke(key);
      else this.resources.markMissing(key);
    };
    this.reportUnavailable = report;
  }
  private notice: string | null = null;
  private history = new Map<string, ReadingSnapshot>();
  private desks = new Map<string, Desk>();
  private inspected = new Set<string>();
  private current?: Desk;
  private session: AbortSignal;
  private scope?: string | null;
  private seq = 0;
  private attached = 0;
  private splitRequest = 0;

  attach() {
    const token = ++this.attached;
    return () => {
      // StrictMode performs a synchronous detach and attach during setup.
      queueMicrotask(() => {
        if (this.attached === token) this.reset();
      });
    };
  }
  private narrow = false;
  private listeners = new Set<() => void>();
  private prefs = {
    temporaryMode: false, restoreEnabled: false, splitEnabled: true,
    cacheEnabled: true, offline: false,
  };

  constructor(session: AbortSignal) {
    this.session = session;
  }

  private nextId = () => 'tab-' + ++this.seq;
  private bulk = (id: string, side: 'left' | 'right' | 'others') => {
    if (!this.current) return;
    const pane = owner(this.current.layout, id);
    if (pane) this.dispatch({ type: 'bulk', side, paneId: pane.id, id });
  };

  // Stable command references keep an unrelated health update, splitter
  // movement or a scroll in another pane out of the viewer render path.
  private commands = {
    dismissNotice: () => {
      this.notice = null;
      this.emit();
    },
    activate: (id: string) => {
      const already = this.current && selectedTab(this.current.layout)?.id === id;
      this.dispatch({ type: 'activate', id });
      if (already) this.resources.revalidate();
    },
    focus: (paneId: string) => this.dispatch({ type: 'focus', paneId }),
    togglePin: (id: string) => this.dispatch({ type: 'pin', id }),
    close: (id: string) => this.dispatch({ type: 'close', id }),
    keep: (id: string) => this.dispatch({ type: 'keep', id }),
    closeAll: (paneId: string) => this.dispatch({ type: 'bulk', paneId, side: 'all' }),
    closeLeft: (id: string) => this.bulk(id, 'left'),
    closeRight: (id: string) => this.bulk(id, 'right'),
    closeOthers: (id: string) => this.bulk(id, 'others'),
    move: (id: string, paneId: string, index?: number) => {
      if (this.current && (this.snapshot.canSplit || owner(this.current.layout, id)?.id === paneId)) {
        this.dispatch({ type: 'move', id, paneId, index });
      }
    },
    swapPanes: (id: string) => {
      if (this.snapshot.canSplit && this.snapshot.splitEnabled) this.dispatch({ type: 'swapPanes', id });
    },
    split: (id: string, side: 'left' | 'right') => {
      if (!this.current || !this.snapshot.canSplit) return;
      const source = owner(this.current.layout, id);
      if (!source) return;
      const { panes } = this.current.layout;
      const target = panes.length === 2 ? panes[side === 'left' ? 0 : 1] : undefined;
      if (source === target) {
        this.commands.activate(id);
        this.commands.setSplitEnabled(true);
      } else if (source.tabs.length > 1) {
        this.dispatch({ type: 'move', id, paneId: 'other', side });
      } else {
        // Keep the only file in the original pane. Reuse a folded copy
        // when possible so repeated gestures do not duplicate the view.
        const match = target?.tabs.find(t => t.resourceKey === source.tabs[0].resourceKey);
        if (match) {
          this.commands.activate(match.id);
          this.commands.setSplitEnabled(true);
        } else this.dispatch({ type: 'copy', id, newId: this.nextId(), side });
      }
    },
    copy: (id: string) => {
      if (this.snapshot.canSplit) this.dispatch({ type: 'copy', id, newId: this.nextId() });
    },
    refresh: (id: string) => {
      const tab = this.current && tabsOf(this.current.layout).find(t => t.id === id);
      if (tab) this.resources.refresh(tab.resourceKey);
    },
    reopen: () => this.dispatch({ type: 'reopen', newId: this.nextId() }),
    navigated: (id: string, seq: number) => this.dispatch({ type: 'navigated', id, seq }),
    setRatio: (ratio: number) => this.dispatch({ type: 'ratio', ratio }),
    collapse: () => this.hide(true),
    resume: () => this.hide(false),
    setTemporaryMode: (temporaryMode: boolean) => this.setPrefs({ temporaryMode }),
    setSplitEnabled: (enabled: boolean) => {
      if (!enabled) return this.setPrefs({ splitEnabled: false });
      if (this.narrow || !this.current || this.current.layout.panes.length !== 2) return;
      this.prefs.splitEnabled = true;
      this.splitRequest++;
      this.emit();
    },
    setCacheEnabled: (cacheEnabled: boolean) => {
      this.resources.setCacheEnabled(cacheEnabled);
      this.setPrefs({ cacheEnabled });
    },
    setRestoreEnabled: (enabled: boolean) => {
      if (!enabled) return this.commands.clearSaved();
      if (!this.scope) return;
      if (!enableSaving(this.scope)) return this.storageError();
      if (this.current) this.current.memoryOnly = false;
      this.prefs.restoreEnabled = true;
      this.emit();
      this.save();
    },
    clearSaved: () => {
      clearSavedWorkspaces();
      for (const desk of this.desks.values()) desk.memoryOnly = false;
      this.setPrefs({ restoreEnabled: false });
    },
    browse: (id: string, input: TabInput) => this.open(input, { mode: 'browse' }, id),
    present: (ids: string[], officeCapable: boolean) => {
      if (!this.current || this.session.aborted) return;
      const tabs = tabsOf(this.current.layout);
      const visible = this.current.hidden ? [] : tabs.filter(t => ids.includes(t.id));
      if (ids.length && !this.current.hidden && !visible.length) return;
      this.resources.reconcile(visible, this.narrow,
        new Set(tabs.filter(t => t.pinned).map(t => t.resourceKey)), officeCapable);
    },
  };

  private storageError(desk = this.current) {
    if (desk) {
      discardSavedAgent(desk.agent.id);
      desk.memoryOnly = true;
    }
    this.notice = 'Could not save previews for this agent. They will stay open until reload.';
    this.emit();
  }

  private saveDesk(desk: Desk) {
    if (this.prefs.restoreEnabled && this.scope && !desk.memoryOnly &&
        !persist(this.scope, desk.agent, desk.layout, this.reading)) this.storageError(desk);
  }

  private project(): PreviewControls {
    const { panes, focusedPaneId, ratio, closed } = this.current?.layout ?? emptyWorkspace();
    return {
      reportUnavailable: this.reportUnavailable,
      notice: this.notice, agentId: this.current?.agent.id, registrationId: this.current?.agent.registration_id,
      panes, focusedPaneId, ratio, narrow: this.narrow, visible: !!panes.length && !this.current?.hidden,
      resources: this.resources, reading: this.reading, canReopen: !!closed.length,
      ...this.prefs, restoreAvailable: !!this.scope, ...this.commands,
      restoreEnabled: this.prefs.restoreEnabled && !this.current?.memoryOnly,
      canSplit: !this.narrow, splitRequest: this.splitRequest,
    };
  }
  private snapshot = this.project();
  get = () => this.snapshot;
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  };
  private emit() {
    this.snapshot = this.project();
    this.listeners.forEach(cb => cb());
  }
  private setPrefs(patch: Partial<typeof this.prefs>) {
    if (Object.entries(patch).every(([key, v]) => this.prefs[key as keyof typeof this.prefs] === v)) return;
    Object.assign(this.prefs, patch);
    this.emit();
  }
  private hide(hidden: boolean) {
    if (!this.current || this.current.hidden === hidden) return;
    this.current.hidden = hidden;
    if (hidden) this.resources.reconcile([], this.narrow, new Set());
    this.emit();
  }

  open(input: TabInput, options: OpenOptions = {}, target?: string) {
    const agent = this.current?.agent;
    if (!agent || this.session.aborted || agent.id !== input.agentId || !validPath(input.path) ||
        input.entry.denied || input.entry.entry_type === 'directory' ||
        !agent.roots.some(r => r.enabled && r.name === input.root)) return;
    const { mode, line } = options;
    if ((mode === 'other' || mode === 'drop') && !this.snapshot.canSplit) return;
    if (mode === 'drop' && (!options.side || !this.snapshot.visible)) return;
    const key = resourceKey(agent, input.root, input.path);
    const tab: PreviewTab = {
      ...input, id: this.nextId(), resourceKey: key, pinned: false, title: input.entry.name,
      temporary: !mode && this.prefs.temporaryMode,
      navigation: line && Number.isSafeInteger(line) && line > 0 ? { seq: ++this.seq, line } : undefined,
    };
    if (mode !== 'background' && this.snapshot.panes.some(p =>
      p.tabs.some(t => t.id === p.selectedTabId && t.resourceKey === key))) this.resources.revalidate();
    this.dispatch({ type: 'open', tab, mode, target, side: options.side });
  }

  private dispatch(cmd: Command) {
    const desk = this.current;
    if (!desk || this.session.aborted) return;
    const before = desk.layout;
    const next = transition(before, cmd);
    // Only explicit comparison gestures can grow a narrow preview. A
    // passive resize, reorder or health update must leave the layout alone.
    const requestSplit = !this.narrow && next.panes.length === 2 && (
      (cmd.type === 'open' && (cmd.mode === 'other' || cmd.mode === 'drop')) ||
      (cmd.type === 'copy' && next !== before) ||
      (cmd.type === 'move' && owner(before, cmd.id)?.id !== owner(next, cmd.id)?.id)
    );
    if (requestSplit) {
      this.prefs.splitEnabled = true;
      this.splitRequest++;
    }
    if (cmd.type === 'open' && cmd.mode !== 'background' && !cmd.target && desk.hidden) desk.hidden = false;
    else if (next === before && !requestSplit) return;
    if (cmd.type === 'open' && cmd.mode === 'background' && !before.panes.length) desk.hidden = true;
    if (cmd.type === 'open' && (cmd.mode === 'other' || cmd.mode === 'drop') && selectedTab(next)?.id === cmd.tab.id) {
      const source = tabsOf(before).find(t => t.resourceKey === cmd.tab.resourceKey);
      if (source) this.reading.restore(cmd.tab.id, this.reading.snapshot(source.id));
    }
    if (cmd.type === 'copy') this.reading.restore(cmd.newId, this.reading.snapshot(cmd.id));
    if (cmd.type === 'reopen') {
      desk.hidden = false;
      this.reading.restore(cmd.newId, this.history.get(before.closed[0].tab.id));
    }
    this.commit(desk, next);
    this.emit();
  }

  private commit(desk: Desk, next: Workspace) {
    const before = desk.layout;
    desk.layout = next;
    const live = tabsOf(next);
    const ids = new Set(live.map(t => t.id));
    const keys = new Set(live.map(t => t.resourceKey));
    const remembered = new Set(next.closed.map(c => c.tab.id));
    for (const { tab } of before.closed) if (!remembered.has(tab.id)) this.history.delete(tab.id);
    for (const tab of tabsOf(before)) {
      if (ids.has(tab.id)) continue;
      if (remembered.has(tab.id)) {
        const snapshot = this.reading.snapshot(tab.id);
        if (snapshot) this.history.set(tab.id, snapshot);
      }
      this.reading.remove(tab.id);
      if (desk === this.current && !keys.has(tab.resourceKey)) this.resources.invalidate(tab.resourceKey);
    }
    if (!live.length && desk === this.current) this.resources.clear();
    this.saveDesk(desk);
  }

  disconnect() {
    if (!this.current) return;
    this.save();
    this.current = undefined;
    this.resources.clear();
    this.emit();
  }

  // Health snapshots are authoritative for enabled roots. Missing agents may
  // simply be re-registering. Keep their layout, never their live content.
  connect(agent: AgentInfo | null, confirmed: AgentInfo[], narrow: boolean, scope: string | null, offline: boolean) {
    if (this.session.aborted) return;
    let changed = this.narrow !== narrow || this.prefs.offline !== offline;
    if (this.scope !== scope) {
      if (this.scope) this.reset();
      this.scope = scope;
      this.prefs.restoreEnabled = savedFor(scope);
      changed = true;
    }
    // Validate even inactive saved layouts on first confirmation. Otherwise
    // a root disabled and re-enabled before first selection revives old paths.
    for (const info of confirmed) {
      if (agent?.id === info.id) continue;
      let desk = this.desks.get(info.id);
      if (!desk && this.prefs.restoreEnabled && scope && !this.inspected.has(info.id)) {
        this.inspected.add(info.id);
        const layout = restore(scope, info, this.reading, this.nextId);
        if (layout.panes.length) {
          desk = { agent: previewAgent(info), layout, hidden: false };
          this.desks.set(info.id, desk);
        }
      }
      if (!desk) continue;
      const layout = transition(desk.layout, { type: 'prune', valid: t => valid(info, t) });
      if (layout !== desk.layout) {
        if (desk === this.current) this.notice = 'Previews closed because their workspace root changed.';
        this.commit(desk, layout);
        changed = true;
      }
    }
    const previous = this.current;
    if (previous?.agent.id !== agent?.id || previous?.agent.registration_id !== agent?.registration_id) {
      this.save();
      this.notice = null;
      this.resources.clear();
      this.current = undefined;
      changed = true;
    }
    if (agent) {
      let desk = this.desks.get(agent.id);
      if (!desk) {
        const layout = this.prefs.restoreEnabled && scope ? restore(scope, agent, this.reading, this.nextId) : emptyWorkspace();
        desk = { agent: previewAgent(agent), layout, hidden: false };
        this.desks.set(agent.id, desk);
      }
      const layout = transition(desk.layout, { type: 'prune', valid: t => valid(agent, t) });
      if (layout !== desk.layout) {
        if (desk === this.current) this.notice = 'Previews closed because their workspace root changed.';
        this.commit(desk, layout);
        changed = true;
      }
      if (this.current !== desk || rootMappings(desk.agent.roots) !== rootMappings(agent.roots)) {
        this.bindReports(desk);
        changed = true;
      }
      desk.agent = previewAgent(agent);
      this.current = desk;
      if (this.narrow && !narrow) desk.hidden = false;
    }
    this.narrow = narrow;
    this.prefs.offline = offline;
    this.resources.setOffline(offline);
    if (changed) this.emit();
  }

  save = () => {
    if (!this.prefs.restoreEnabled || !this.scope || this.session.aborted) return;
    for (const desk of this.desks.values()) this.saveDesk(desk);
  };

  reset = () => {
    this.current = undefined;
    this.reportUnavailable = () => {};
    this.desks.clear();
    this.inspected.clear();
    this.resources.clear();
    this.reading.clear();
    this.history.clear();
    this.notice = null;
    this.prefs.restoreEnabled = false;
    if (this.session.aborted) clearSavedWorkspaces();
    this.emit();
  };
}
