import { describe, expect, it } from 'vitest';
import { selectedTab, type PreviewTab } from '../previewTabs';
import { emptyWorkspace, owner, transition, type Command, type Workspace } from './model';

function file(id: string, name = id): PreviewTab {
  return {
    id, title: name, resourceKey: JSON.stringify(['A', 'data', name]), agentId: 'A',
    root: 'data', path: '/' + name, temporary: false,
    entry: { name, entry_type: 'file', size: null, modified: null, denied: false },
  };
}
const opened = (...ids: string[]) => ids.reduce((s, id) => transition(s, { type: 'open', tab: file(id) }), emptyWorkspace());
const order = (s: Workspace) => s.panes.map(p => p.tabs.map(t => t.id));

describe('preview commands', () => {
  it('exchanges pane positions without closing, copying or reselecting either reader', () => {
    const single = opened('csv', 'md');
    const swap = { type: 'swapPanes', id: 'md' } as const;
    expect(transition(single, swap)).toBe(single);
    const split = transition({ ...single, ratio: .37 }, { type: 'move', paneId: 'other', id: 'md' });
    const reversed = transition(transition(split, { type: 'focus', paneId: 'left' }), swap);
    expect(reversed.panes[0]).toBe(split.panes[1]);
    expect(reversed.panes[1]).toBe(split.panes[0]);
    expect(reversed.focusedPaneId).toBe(split.panes[1].id);
    expect(reversed.ratio).toBe(.37);
    expect(reversed.closed).toBe(split.closed);
    expect(transition(reversed, swap)).toEqual(split);
    expect(transition(reversed, { type: 'swapPanes', id: 'gone' })).toBe(reversed);
  });

  it('separates resource, instance, selection and focus through moves, merges and reopening', () => {
    let s = opened('one');
    const apply = (cmd: Command) => { s = transition(s, cmd); };
    apply({ type: 'open', tab: file('unused', 'one') });
    expect(order(s)).toEqual([['one']]);
    apply({ type: 'copy', id: 'one', newId: 'two' });
    expect(order(s)).toEqual([['one'], ['two']]);
    expect(selectedTab(s)?.resourceKey).toBe(file('one').resourceKey);
    apply({ type: 'focus', paneId: 'left' });
    apply({ type: 'open', tab: file('duplicate', 'one') });
    expect(selectedTab(s)?.id).toBe('one');
    apply({ type: 'open', tab: file('three') });
    expect(s.panes.map(p => p.selectedTabId)).toEqual(['three', 'two']);
    apply({ type: 'move', id: 'three', paneId: 'right' });
    expect(order(s)).toEqual([['one'], ['two', 'three']]);
    apply({ type: 'close', id: 'one' });
    expect(order(s)).toEqual([['two', 'three']]);
    apply({ type: 'close', id: 'two' });
    apply({ type: 'reopen', newId: 'four' });
    expect(order(s)).toEqual([['four', 'three']]);
    expect(selectedTab(s)?.id).toBe('four');
    for (const type of ['activate', 'close', 'keep'] as const) {
      expect(transition(s, { type, id: 'two' })).toBe(s);
    }
  });

  it('selects a nearest neighbour to the right on ties and drops unavailable roots from history', () => {
    let s = transition(opened('a', 'b', 'c', 'd'), { type: 'activate', id: 'b' });
    s = transition(s, { type: 'close', id: 'b' });
    expect(selectedTab(s)?.id).toBe('c');
    s = transition(s, { type: 'prune', valid: t => t.id === 'a' || t.id === 'd' });
    expect(selectedTab(s)?.id).toBe('d');
    expect(s.closed).toHaveLength(0);
    s = transition(s, { type: 'prune', valid: () => false });
    expect(s).toEqual(emptyWorkspace());
  });

  it('protects regular tabs from browsing, reuses one temporary view and can keep it', () => {
    let s = opened('p');
    s = transition(s, { type: 'open', tab: file('q'), mode: 'browse', target: 'p' });
    expect(selectedTab(s)?.temporary).toBe(true);
    expect(transition(s, { type: 'open', tab: file('late'), mode: 'browse', target: 'p' })).toBe(s);
    s = transition(s, { type: 'open', tab: file('r'), mode: 'browse', target: 'q' });
    expect(order(s)).toEqual([['p', 'r']]);
    s = transition(s, { type: 'open', tab: file('unused', 'r'), mode: 'keep' });
    expect(selectedTab(s)?.temporary).toBe(false);
    s = transition(s, { type: 'open', tab: file('t'), mode: 'browse', target: 'r' });
    expect(order(s)).toEqual([['p', 'r', 't']]);
    s = transition(s, { type: 'bulk', paneId: 'left', side: 'all' });
    expect(s.panes).toHaveLength(0);
    expect(s.closed.map(c => c.tab.id)).toEqual(['r', 'p']);
  });

  it.each(['left', 'right', 'others'] as const)('limits bulk %s to local siblings', side => {
    let s = opened('a', 'b', 'c', 'd');
    s = transition(s, { type: 'copy', id: 'a', newId: 'e' });
    expect(transition(s, { type: 'bulk', paneId: 'right', id: 'b', side })).toBe(s);
    s = transition(s, { type: 'bulk', paneId: 'left', id: 'b', side });
    const kept = { left: ['b', 'c', 'd'], right: ['a', 'b'], others: ['b'] };
    expect(order(s)).toEqual([kept[side], ['e']]);
    expect(selectedTab(s)?.id).toBe('e');
    while (s.closed.length) s = transition(s, { type: 'reopen', newId: s.closed[0].tab.id + '-restored' });
    expect(s.panes.map(p => p.tabs.map(t => t.title))).toEqual([['a', 'b', 'c', 'd'], ['a']]);
  });

  it('keeps a background open lazy and does not consume a newer search navigation', () => {
    let s = transition(opened('p'), { type: 'open', tab: file('q'), mode: 'background' });
    expect(selectedTab(s)?.id).toBe('p');
    for (const seq of [1, 2]) {
      s = transition(s, { type: 'open', tab: { ...file('unused', 'q'), navigation: { seq, line: seq + 10 } } });
    }
    expect(selectedTab(s)?.id).toBe('q');
    expect(transition(s, { type: 'navigated', id: 'q', seq: 1 })).toBe(s);
    expect(selectedTab(transition(s, { type: 'navigated', id: 'q', seq: 2 }))?.navigation).toBeUndefined();
  });

  it('maintains membership and bounded history through 2500 deterministic random operations', () => {
    let seed = 456781;
    const pick = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed / 4294967296 * n);
    };
    let s = emptyWorkspace();
    for (let i = 1; i <= 2500; i++) {
      const tab = file('id-' + i, 'r' + pick(16));
      const tabs = s.panes.flatMap(p => p.tabs);
      const id = tabs[pick(tabs.length)]?.id ?? '';
      const paneId = owner(s, id)?.id ?? 'left';
      const commands: Command[] = [
        { type: 'open', tab }, { type: 'open', tab: { ...tab, temporary: true } },
        { type: 'open', tab, mode: 'other' }, { type: 'open', tab, mode: 'background' },
        { type: 'open', tab, mode: 'browse' }, { type: 'activate', id }, { type: 'keep', id },
        { type: 'move', id, paneId: 'other' }, { type: 'move', id, paneId, index: pick(6) },
        { type: 'bulk', paneId, side: 'all' }, { type: 'copy', id, newId: tab.id }, { type: 'close', id },
        { type: 'reopen', newId: tab.id }, { type: 'bulk', paneId, id, side: 'others' },
        { type: 'prune', valid: t => t.resourceKey !== tab.resourceKey },
      ];
      const before = JSON.stringify(s);
      const next = transition(s, commands[pick(commands.length)]);
      expect(JSON.stringify(s)).toBe(before);
      s = next;
      expect(s.panes.length).toBeLessThanOrEqual(2);
      expect(!!selectedTab(s)).toBe(!!s.panes.length);
      const all = s.panes.flatMap(p => p.tabs);
      expect(new Set(all.map(t => t.id)).size).toBe(all.length);
      expect(s.closed.length).toBeLessThanOrEqual(20);
      for (const pane of s.panes) {
        expect(pane.tabs.some(t => t.id === pane.selectedTabId)).toBe(true);
        expect(pane.tabs.filter(t => t.temporary).length).toBeLessThanOrEqual(1);
      }
    }
  });
});

it('drops an unconsumed search jump only when its own tab is deselected', () => {
  const tab = { ...file('a'), navigation: { seq: 1, line: 100 } };
  let s = transition(emptyWorkspace(), { type: 'open', tab });
  s = transition(s, { type: 'copy', id: 'a', newId: 'b' });
  expect(s.panes[0].tabs[0].navigation).toEqual(tab.navigation);
  expect(selectedTab(s)?.navigation).toBeUndefined();
  s = transition(s, { type: 'focus', paneId: 'left' });
  s = transition(s, { type: 'open', tab: file('c') });
  s = transition(s, { type: 'activate', id: 'a' });
  expect(selectedTab(s)?.navigation).toBeUndefined();
});
