import { afterEach, expect, it, vi } from 'vitest';
import type { AgentInfo } from '../../api/client';
import { selectedTab } from '../previewTabs';
import { PreviewController } from './controller';

function agent(id = 'a', path = '/private-mapping') {
  return {
    id, name: id, registration_id: 'r1', status: 'online', last_seen: 0, rtt_ms: 1, inflight: 0,
    resource_revision: 1, pending_resource_update: false, last_config_error: null,
    collections_revision: 1, pending_collections_update: false, collections: [],
    roots: [{ name: 'data', path_display: path, enabled: true, pinned_folders: [] }],
  } satisfies AgentInfo;
}
const input = (name: string, agentId = 'a') => ({
  agentId, root: 'data', path: '/' + name,
  entry: { name, size: null, modified: null, denied: false, entry_type: 'file' as const },
});
const key = 'filebox.preview.v1.agent.a';
const a = agent();
const b = agent('b');
function start(scope: string | null = 'scope', machine = a) {
  const session = new AbortController();
  const controller = new PreviewController(session.signal);
  session.signal.addEventListener('abort', controller.reset);
  controller.connect(machine, [machine], false, scope, false);
  return { controller, session, current: () => selectedTab(controller.get())! };
}
afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

it('has stable snapshots, survives StrictMode replay and releases resources on final detach', async () => {
  const { controller: c } = start();
  const clear = vi.spyOn(c.resources, 'clear');
  c.attach()();
  const detach = c.attach();
  c.open(input('data.md'));
  const old = c.get();
  await Promise.resolve();
  expect(c.get()).toBe(old);
  expect(clear).not.toHaveBeenCalled();
  detach();
  await Promise.resolve();
  expect(clear).toHaveBeenCalledTimes(1);
  expect(c.get().panes).toHaveLength(0);
});

it('keeps two reading positions on one resource, restores closed tabs and rejects stale commands', () => {
  const { controller: c, current } = start();
  c.open(input('report.pdf'));
  const first = current();
  const pos = (page: number) => ({ main: { kind: 'pdf' as const, page, fraction: .45, left: 0, zoom: 1 } });
  c.reading.restore(first.id, pos(5));
  c.get().copy(first.id);
  const second = current();
  expect(second.resourceKey).toBe(first.resourceKey);
  expect(c.reading.snapshot(second.id)).toEqual(pos(5));
  c.reading.restore(second.id, pos(37));
  c.get().close(first.id);
  expect(c.reading.snapshot(first.id)).toBeUndefined();
  expect(c.reading.snapshot(second.id)).toEqual(pos(37));
  c.get().reopen();
  expect(current().id).not.toBe(first.id);
  expect(c.reading.snapshot(current().id)).toEqual(pos(5));
  const before = c.get();
  c.get().close(first.id);
  c.get().browse(first.id, input('ignored.txt'));
  expect(c.get()).toBe(before);
});

it('restores the order and reading positions of regular tabs after closing a pane with a temporary tab', () => {
  const { controller: c, current } = start();
  const pos = (page: number) => ({ main: { kind: 'pdf' as const, page, fraction: .45, left: 0, zoom: 1 } });
  for (const page of [5, 12, 37]) {
    c.open(input(page + '.pdf'));
    c.reading.restore(current().id, pos(page));
    if (page === 5) c.get().browse(current().id, input('temporary.pdf'));
  }
  expect(c.get().panes[0].tabs.map(t => t.temporary)).toEqual([false, true, false, false]);
  c.get().closeAll(c.get().panes[0].id);
  expect(c.get().panes).toHaveLength(0);
  for (const page of [37, 12, 5]) {
    c.get().reopen();
    expect(current().title).toBe(page + '.pdf');
    expect(c.reading.snapshot(current().id)).toEqual(pos(page));
  }
  expect(c.get().panes[0].tabs.map(t => t.title)).toEqual(['5.pdf', '12.pdf', '37.pdf']);
  expect(c.get().canReopen).toBe(false);
});

it('targets the displayed side after merging into the original right pane and splitting again', () => {
  const { controller: c, current } = start();
  const drop = (name: string, side: 'left' | 'right') => c.open(input(name), { mode: 'drop', side });
  drop('ignored', 'right');
  expect(c.get().panes).toHaveLength(0);
  c.open(input('first'));
  const first = current();
  drop('second', 'right');
  const second = current();
  c.get().close(first.id);
  expect(c.get().panes.map(p => p.id)).toEqual(['right']);
  drop('third', 'right');
  const third = current();
  expect(c.get().panes.map(p => p.selectedTabId)).toEqual([second.id, third.id]);
  drop('second', 'left');
  expect(current()).toBe(second);
  drop('second', 'right');
  const copy = current();
  expect(copy.id).not.toBe(second.id);
  expect(copy.resourceKey).toBe(second.resourceKey);
  drop('third', 'right');
  expect(current()).toBe(third);
  expect(c.get().panes.map(p => p.tabs.length)).toEqual([1, 2]);
});

it('keeps a folded comparison during reorder and restores it on an explicit cross-pane action', () => {
  const { controller: c, current } = start();
  c.open(input('first'));
  const first = current();
  c.open(input('second'));
  c.get().copy(current().id);
  c.get().focus('left');
  c.get().setSplitEnabled(false);
  const { splitRequest } = c.get();
  c.get().move(first.id, 'left', 1);
  expect(c.get()).toMatchObject({ splitEnabled: false, splitRequest });
  c.get().move(first.id, 'other');
  expect(c.get()).toMatchObject({ splitEnabled: true, splitRequest: splitRequest + 1, focusedPaneId: 'right' });
  expect(current()).toBe(first);
  c.connect(a, [a], true, 'scope', false);
  const before = c.get();
  c.open(input('ignored'), { mode: 'drop', side: 'left' });
  c.get().copy(first.id);
  expect(c.get()).toBe(before);
});

it('splits on either physical side and targets the same side for subsequent file drops', () => {
  const { controller: c, current } = start();
  c.open(input('one'));
  const one = current();
  c.open(input('two'));
  const two = current();
  c.get().split(two.id, 'left');
  expect(c.get().panes.map(p => p.selectedTabId)).toEqual([two.id, one.id]);
  c.open(input('three'), { mode: 'drop', side: 'right' });
  expect(c.get().panes.map(p => p.tabs.map(t => t.title))).toEqual([['two'], ['one', 'three']]);
  c.get().setSplitEnabled(false);
  c.get().split(one.id, 'left');
  expect(c.get().panes.map(p => p.tabs.map(t => t.title))).toEqual([['two', 'one'], ['three']]);
  expect(c.get().splitEnabled).toBe(true);
  expect(current()).toBe(one);
});

it('preserves independent layouts across A, B, A and discards remapped inactive history', () => {
  const { controller: c, current } = start();
  c.open(input('one'));
  c.open(input('two'));
  c.get().close(current().id);
  const first = current();
  c.connect(b, [a, b], false, 'scope', false);
  c.open(input('other', 'b'));
  expect(current().title).toBe('other');
  c.connect(a, [a, b], false, 'scope', false);
  expect(current()).toBe(first);
  expect(c.get().canReopen).toBe(true);
  const remap = agent('a', '/replaced');
  c.connect(b, [b, remap], false, 'scope', false);
  expect(current().title).toBe('other');
  c.connect(remap, [b, remap], false, 'scope', false);
  expect(current()).toBeUndefined();
  expect(c.get().canReopen).toBe(false);
});

it('rechecks on a replacement registration but clears resources when the Agent disappears', () => {
  const { controller: c, current } = start();
  const clear = vi.spyOn(c.resources, 'clear');
  const revalidate = vi.spyOn(c.resources, 'revalidate');
  c.open(input('notes.md'));
  const first = current();
  c.connect({ ...a, registration_id: 'r2' }, [], false, 'scope', false);
  expect(clear).not.toHaveBeenCalled();
  expect(revalidate).toHaveBeenCalledExactlyOnceWith(true);
  expect(current()).toBe(first);
  c.disconnect();
  expect(clear).toHaveBeenCalledOnce();
  expect(current()).toBeUndefined();
  c.connect(a, [a], false, 'scope', false);
  expect(current()).toBe(first);
});

it('rejects invalid paths, unavailable roots, stale machines, directories and denied files', () => {
  const { controller: c } = start();
  const f = input('notes.md');
  for (const path of ['bad', '/a/../b', '//b', '/./b', '/b\0']) c.open({ ...f, path });
  c.open({ ...f, root: 'other' });
  c.open({ ...f, agentId: 'b' });
  c.open({ ...f, entry: { ...f.entry, denied: true } });
  c.open({ ...f, entry: { ...f.entry, entry_type: 'directory' } });
  expect(c.get().panes).toEqual([]);
});

it('keeps a first background tab lazy until resumed and preserves desktop selection across mobile Back', () => {
  const { controller: c, current } = start();
  c.open(input('a.md'), { mode: 'background' });
  expect(c.get().visible).toBe(false);
  expect(c.resources.get(current().resourceKey).status).toBe('idle');
  c.get().resume();
  c.get().copy(current().id);
  c.get().setRatio(.32);
  const panes = c.get().panes;
  c.connect(a, [a], true, 'scope', false);
  c.get().collapse();
  expect(c.get().visible).toBe(false);
  c.connect(a, [a], false, 'scope', false);
  expect(c.get()).toMatchObject({ visible: true, panes, ratio: .32 });
});

it('only stores whitelisted anchors, regular instances and scope-checked root mappings', () => {
  const { controller: c, current } = start();
  c.open(input('read.py'), { line: 133 });
  c.reading.restore(current().id, { main: { kind: 'monaco', viewState: { secret: 'private text' }, line: 25, wrap: true } });
  c.get().copy(current().id);
  c.get().setTemporaryMode(true);
  c.open(input('temporary.md'));
  expect(sessionStorage.length).toBe(0);
  c.get().setRestoreEnabled(true);
  const raw = sessionStorage.getItem(key)!;
  expect(raw).not.toMatch(/private|temporary|secret|navigation|viewState|resourceKey|agentId|pinned/);
  // Existing v1 layouts may contain retired fields. Preserve the reader,
  // discard those fields and write the current schema on the next save.
  const legacy = JSON.parse(raw);
  legacy.panes[0].tabs[0].pinned = true;
  sessionStorage.setItem(key, JSON.stringify(legacy));
  const restored = start();
  expect(restored.controller.get().panes.map(p => p.tabs.length)).toEqual([1, 1]);
  expect(restored.controller.get().panes[0].tabs[0]).not.toHaveProperty('pinned');
  restored.controller.save();
  expect(sessionStorage.getItem(key)).not.toContain('pinned');
  expect(restored.controller.reading.snapshot(restored.current().id)?.main).toEqual({ kind: 'monaco', line: 25, wrap: true });
  expect(start('scope', agent('a', '/different')).controller.get().panes).toEqual([]);
  expect(sessionStorage.getItem(key)).toBeNull();
  c.save();
  expect(start('next-login').controller.get().panes).toEqual([]);
  expect(sessionStorage.length).toBe(0);
});

it('falls back to memory when the Hub lacks a verified scope or storage fails', () => {
  const legacy = start(null);
  legacy.controller.get().setRestoreEnabled(true);
  expect(legacy.controller.get().restoreEnabled).toBe(false);
  const { controller: c, current } = start();
  c.open(input('a.txt'));
  c.get().setRestoreEnabled(true);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota'); });
  c.open(input('b.txt'));
  expect(c.get().restoreEnabled).toBe(false);
  expect(current().title).toBe('b.txt');
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('discards malformed, oversized and unsupported records before creating any instances', () => {
  const { controller: c } = start();
  c.open(input('one.md'));
  c.get().setRestoreEnabled(true);
  const data = JSON.parse(sessionStorage.getItem(key)!);
  const pane = data.panes[0];
  for (const bad of ['{', 'x'.repeat(600_000), ...[
    { v: 2 }, { ratio: -1 }, { focus: 'missing' }, { panes: [pane, pane] },
    { panes: [{ ...pane, selected: 9 }] }, { panes: [{ ...pane, tabs: Array(201).fill(pane.tabs[0]) }] },
    { panes: [{ ...pane, tabs: [{ ...pane.tabs[0], path: '/../escape' }] }] },
  ].map(patch => JSON.stringify({ ...data, ...patch }))]) {
    sessionStorage.setItem(key, bad);
    expect(start().controller.get().panes).toEqual([]);
    expect(sessionStorage.getItem(key)).toBeNull();
  }
});

it('clears all recovery data on sign-out and never accepts a late action', () => {
  const { controller: c, current, session } = start();
  sessionStorage.setItem('unrelated', 'kept');
  c.open(input('a.md'));
  c.get().setRestoreEnabled(true);
  c.get().close(current().id);
  c.open(input('b.md'));
  session.abort();
  c.open(input('late.md'));
  expect(c.get().canReopen).toBe(false);
  expect(current()).toBeUndefined();
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem('unrelated')).toBe('kept');
});

it('prunes saved but unvisited roots on confirmation even without a current machine', () => {
  const { controller: first } = start();
  first.open(input('private.md'));
  first.get().setRestoreEnabled(true);
  const disabled = { ...a, roots: [{ ...a.roots[0], enabled: false }] };
  const restored = new PreviewController(new AbortController().signal);
  restored.connect(null, [disabled, b], false, 'scope', false);
  expect(sessionStorage.getItem(key)).toBeNull();
  restored.connect(a, [a, b], false, 'scope', false);
  expect(restored.get().panes).toHaveLength(0);
});

it('isolates storage errors to the affected machine and allows retry', () => {
  const { controller: c } = start();
  c.open(input('a.md'));
  c.get().setRestoreEnabled(true);
  c.connect(b, [a, b], false, 'scope', false);
  c.open(input('one.md', 'b'));
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw Error('quota'); });
  c.open(input('two.md', 'b'));
  expect(c.get().restoreEnabled).toBe(false);
  expect(sessionStorage.getItem('filebox.preview.v1.agent.b')).toBeNull();
  expect(start().current().title).toBe('a.md');
  set.mockRestore();
  c.get().setRestoreEnabled(true);
  expect(c.get().restoreEnabled).toBe(true);
  expect(start('scope', b).current().title).toBe('two.md');
});

it('honors confirmed collection denials but ignores reports from a previous visit or registration', () => {
  const { controller: c, current } = start();
  c.open(input('data.md'));
  c.get().copy(current().id);
  const prior = c.get().reportUnavailable;
  c.connect(b, [a, b], false, 'scope', false);
  c.connect(a, [a, b], false, 'scope', false);
  prior('data', '/data.md', true);
  expect(c.get().panes).toHaveLength(2);
  const previous = c.get().reportUnavailable;
  c.connect({ ...a, registration_id: 'r2' }, [], false, 'scope', false);
  previous('data', '/data.md', true);
  expect(c.get().panes).toHaveLength(2);
  c.get().reportUnavailable('data', '/data.md', true);
  expect(c.get().panes).toHaveLength(0);
  expect(c.get().canReopen).toBe(false);
});
