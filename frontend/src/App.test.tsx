import { act, StrictMode, useEffect, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from './api/client';
import type { FileBrowser } from './components/FileBrowser';
import type { ExplorerView } from './components/ExplorerView';
import type { WorkspaceSearchProps } from './components/WorkspaceSearch';
import { rotateSession } from './state/sessionScope';
import App from './App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Exercise the real navigation, keyboard handlers, sidebar and preview lifecycle.
// Replace network-backed leaves with controls that report the same user intents.
vi.mock('./state/session', () => ({ useSession: () => ({ loggedIn: true }) }));
vi.mock('./state/health', () => ({ useHealth: () => ({ agents, confirmedAgents: agents, invalidate: refresh }) }));
vi.mock('./components/HubActivity', () => ({ HubActivity: () => <div id="activity" /> }));
vi.mock('./components/LoginAudit', () => ({ LoginAudit: () => <div id="audit" /> }));
let previewRenderCount = 0;
vi.mock('./components/PreviewPane', () => ({
  PreviewPane: ({ path, navigation }: { path: string; navigation?: { line: number } }) => {
    previewRenderCount++;
    return <div id="preview" data-line={navigation?.line}>{path}</div>;
  },
}));
vi.mock('./components/FileBrowser', () => ({
  FileBrowser: function Files({ selectedRoot, currentPath, onApplyNav, onSwitchRoot, onFileSelect,
    onEntriesChange }: ComponentProps<typeof FileBrowser>) {
    useEffect(() => {
      if (selectedRoot) onEntriesChange?.({ root: selectedRoot, path: currentPath, entries });
    }, [onEntriesChange, selectedRoot, currentPath]);
    return <div id="files">
      <span id="position">{selectedRoot}:{currentPath}</span>
      <button title="Browse" onClick={() => onApplyNav('data', '/work')} />
      <button title="Switch" onClick={() => onSwitchRoot(selectedRoot === 'data' ? 'alt' : 'data')} />
      <button title="Open" onClick={() => onFileSelect(selectedRoot!, '/a.txt', entries[0])} />
    </div>;
  },
}));
vi.mock('./components/ExplorerView', () => ({
  ExplorerView: ({ currentDir, active }: ComponentProps<typeof ExplorerView>) =>
    <div id="tree" data-active={active}>{currentDir?.path}</div>,
}));
vi.mock('./components/WorkspaceSearch', () => ({ WorkspaceSearch: Search }));

function Search({ open, onOpenFile, onPreviewFile }: WorkspaceSearchProps) {
  return <div id="search" hidden={!open}>
    <button title="Locate" onClick={() => onOpenFile?.('data', '/hit')} />
    <button title="Preview hit" onClick={() => onPreviewFile?.('data', '/a.txt', 183)} />
  </div>;
}

const entries: api.FsEntry[] = ['a.txt', 'private', 'b.txt'].map(name => ({
  name, entry_type: 'file', denied: name === 'private', size: null, modified: null,
}));
function agent(id: string): api.AgentInfo {
  return {
    id, name: id, status: 'online', rtt_ms: null, last_seen: 0, inflight: 0,
    resource_revision: 1, pending_resource_update: false, last_config_error: null,
    collections_revision: 1, pending_collections_update: false, collections: [],
    roots: ['data', 'alt'].map(name => ({ name, enabled: true, path_display: '/', pinned_folders: [] })),
  };
}

const streams: EventTarget[] = [];
function emit(type: string, data: Record<string, unknown>) {
  streams.at(-1)!.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
}

let agents: api.AgentInfo[];
const refresh = vi.fn();
let root: Root;
let host: HTMLDivElement;
const find = (selector: string) => host.querySelector<HTMLElement>(selector);
const click = (title: string) => act(() => find(`[title="${title}"]`)!.click());
const key = (key: string) => act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key })); });
const render = () => act(async () => root.render(<App />));

beforeEach(() => {
  rotateSession();
  streams.length = 0;
  previewRenderCount = 0;
  refresh.mockClear();
  agents = [agent('A'), agent('B')];
  localStorage.clear();
  localStorage.setItem('filebox.lastAgent', 'A');
  vi.spyOn(api, 'eventsAccessUrl').mockResolvedValue({ url: '/events', expiresInSec: 1800 });
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor() {
      super();
      streams.push(this);
    }
    close() {}
  });
  vi.spyOn(api, 'fsStat').mockResolvedValue({ stat: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('shares the directory across persistent lists and keeps a closed search mounted', async () => {
  await render();
  const files = find('#files');
  const tree = find('#tree');
  const search = find('#search');
  click('Browse');
  click('Explorer');
  expect(find('#tree')?.textContent).toBe('/work');
  click('Search');
  click('Locate');
  expect(find('#tree')?.dataset.active).toBe('true');
  expect(find('#position')?.textContent).toBe('data:/hit');
  key('Escape');
  click('Audit');
  expect(find('#audit')).toBeTruthy();
  click('Files');
  expect(find('#files')).toBe(files);
  expect(find('#tree')).toBe(tree);
  expect(find('#search')).toBe(search);
  expect(search?.hidden).toBe(true);
});

it('opens pins in Files and lets search reveal a directory without losing desktop tabs', async () => {
  agents[0].roots[0].pinned_folders = ['/pin'];
  vi.mocked(api.fsStat).mockResolvedValue({
    stat: { path: '/pin', entry_type: 'directory', size: 0, modified: null, denied: false },
  });
  await render();
  click('Open');
  click('Explorer');
  click('data › pin');
  expect(find('#tree')?.dataset.active).toBe('false');
  expect(find('#position')?.textContent).toBe('data:/pin');
  click('Audit');
  click('Search');
  click('Locate');
  expect(find('#audit')).toBeNull();
  expect(find('#position')?.textContent).toBe('data:/hit');
  expect(find('#preview')?.textContent).toBe('/a.txt');
  click('data › pin');
  expect(find('#position')?.textContent).toBe('data:/pin');
});

it('restores each root and agent independently and prunes tabs on root removal', async () => {
  await render();
  click('Browse');
  click('Switch');
  expect(find('#position')?.textContent).toBe('alt:/');
  click('Open');
  agents[0] = { ...agent('A'), roots: [agents[0].roots[0]] };
  agents = [...agents];
  await render();
  expect(find('#preview')).toBeNull();
  expect(find('#position')?.textContent).toBe('data:/work');
  click('B (Online)');
  expect(find('#position')?.textContent).toBe('data:/');
  click('Open');
  click('A (Online)');
  expect(find('#preview')).toBeNull();
  expect(find('#position')?.textContent).toBe('data:/work');
});

it('delivers search lines without resetting the viewer, closes search first, and skips denied siblings', async () => {
  await render();
  click('Open');
  const preview = find('#preview');
  click('Open');
  expect(find('#preview')).toBe(preview);
  click('Search');
  click('Preview hit');
  expect(find('#preview')).toBe(preview);
  expect(preview?.dataset.line).toBe('183');
  key('Escape');
  expect(find('#search')?.hidden).toBe(true);
  expect(find('#preview')?.textContent).toBe('/a.txt');
  key('ArrowRight');
  expect(find('#preview')?.textContent).toBe('/b.txt');
  key('Escape');
  expect(find('#preview')).toBeNull();
  const resume = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Show previews (2)');
  expect(resume).toBeTruthy();
  act(() => resume!.click());
  expect(find('#preview')?.textContent).toBe('/b.txt');
  key('ArrowLeft');
  expect(find('#preview')?.textContent).toBe('/a.txt');
});

it('uses mobile Back to dismiss search, then the full-screen Explorer preview', async () => {
  vi.stubGlobal('innerWidth', 390);
  localStorage.setItem('filebox.view', 'explorer');
  await render();
  const back = () => act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  act(() => find('[aria-label="Search"]')!.click());
  click('Preview hit');
  expect(find('#search')?.hidden).toBe(true);
  expect(find('[title="Back to Explorer"]')).toBeTruthy();
  act(() => find('[aria-label="Search"]')!.click());
  back();
  expect(find('#search')?.hidden).toBe(true);
  expect(find('#preview')).toBeTruthy();
  back();
  expect(find('#preview')).toBeNull();
  expect(find('#tree')?.dataset.active).toBe('true');
});

it('allows activity and audit without an agent and remembers a temporarily absent selection', async () => {
  localStorage.setItem('filebox.lastAgent', 'missing');
  await render();
  expect(localStorage.getItem('filebox.lastAgent')).toBe('missing');
  click('Activity');
  expect(find('#activity')).toBeTruthy();
  click('Audit');
  expect(find('#activity')).toBeNull();
  expect(find('#audit')).toBeTruthy();
  expect(find('#files')).toBeNull();
});

it('preserves both lists across the mobile breakpoint without duplicate preview bodies', async () => {
  await render();
  const files = find('#files');
  const tree = find('#tree');
  click('Open');
  for (const width of [390, 1200]) {
    vi.stubGlobal('innerWidth', width);
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(find('#files')).toBe(files);
    expect(find('#tree')).toBe(tree);
    expect(host.querySelectorAll('#preview')).toHaveLength(1);
    expect(find('#preview')?.closest('[style*="visibility: hidden"]')).toBeNull();
  }
});

it('never probes another agent’s path or lets an aborted restore overwrite a new location', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({
    A: { root: 'data', path: '/old' },
    B: { root: 'data', path: '/other' },
  }));
  let finishProbe!: () => void;
  const probe = new Promise<{ stat: null }>(resolve => {
    finishProbe = () => resolve({ stat: null });
  });
  vi.mocked(api.fsStat).mockReturnValueOnce(probe).mockRejectedValue(new Error('offline'));
  await render();
  const signal = vi.mocked(api.fsStat).mock.calls[0][3];
  await act(async () => find('[title="B (Online)"]')!.click());
  expect(signal?.aborted).toBe(true);
  expect(vi.mocked(api.fsStat).mock.calls.map(([id, , path]) => [id, path])).toEqual([
    ['A', '/old'], ['B', '/other'],
  ]);
  await act(async () => finishProbe());
  expect(find('#position')?.textContent).toBe('data:/other');
});

it('persists the nearest surviving ancestor once, even across health updates', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({ A: { root: 'data', path: '/work/gone' } }));
  vi.mocked(api.fsStat).mockResolvedValueOnce({ stat: null }).mockResolvedValueOnce({
    stat: { path: '/work', entry_type: 'directory', size: 0, modified: null, denied: false },
  });
  await render();
  expect(find('#position')?.textContent).toBe('data:/work');
  expect(JSON.parse(localStorage.getItem('filebox.navPos')!).A.path).toBe('/work');
  agents = [agent('A'), agent('B')];
  await render();
  expect(api.fsStat).toHaveBeenCalledTimes(2);
});

it('routes health and progress on one stream, filters local overlays and expires idle toasts', async () => {
  vi.useFakeTimers();
  await render();
  expect(streams).toHaveLength(1);
  expect(api.eventsAccessUrl).toHaveBeenCalledTimes(1);
  const progress = { req_id: 'job', phase: 'read', processed: 512, total: 1024 };
  act(() => {
    emit('sync_required', {});
    emit('progress', { ...progress, phase: 'search', message: 'local search' });
    emit('progress', { ...progress, req_id: 'office_convert_doc', message: 'local office' });
    emit('progress', progress);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('local');
  expect(host.textContent).toContain('512 B / 1 KB');
  act(() => {
    vi.advanceTimersByTime(4000);
    emit('progress', { ...progress, processed: 640 });
    vi.advanceTimersByTime(1000);
  });
  expect(host.textContent).toContain('640 B / 1 KB');
  act(() => { vi.advanceTimersByTime(4000); });
  expect(host.textContent).not.toContain('640 B / 1 KB');
});

it('refreshes only an active Transfer list for the matching agent', async () => {
  vi.useFakeTimers();
  const update = (id: string) => act(async () => {
    emit('temp_updated', { agent_id: id });
    await vi.advanceTimersByTimeAsync(100);
  });
  agents[0] = { ...agent('A'), capabilities: { temp_upload: true }, temp_root_name: 'temp', temp_target_id: 'original' };
  const list = vi.spyOn(api, 'fsList').mockResolvedValue({ items: [], next_cursor: null });
  await render();
  await act(async () => find('[title="Transfer"]')!.click());
  expect(list).toHaveBeenCalledTimes(1);
  await update('B');
  expect(list).toHaveBeenCalledTimes(1);
  await update('A');
  expect(list).toHaveBeenCalledTimes(2);
  click('Files');
  await update('A');
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => find('[title="Transfer"]')!.click());
  expect(list).toHaveBeenCalledTimes(3);
});

it('hands a window drop to the selected destination exactly once in StrictMode', async () => {
  agents[0] = { ...agent('A'), capabilities: { temp_upload: true }, temp_root_name: 'temp', temp_target_id: 'original' };
  vi.spyOn(api, 'fsList').mockResolvedValue({ items: [], next_cursor: null });
  const upload = vi.spyOn(api, 'uploadTempFile').mockResolvedValue({ ok: true, name: 'a.txt', size: 1 });
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  const file = new File(['a'], 'a.txt');
  const drop = () => {
    const event = new Event('drop', { cancelable: true });
    Object.assign(event, { dataTransfer: { types: ['Files'], files: [file] } });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  await act(async () => { expect(drop()).toBe(true); });
  expect(upload).toHaveBeenCalledExactlyOnceWith({ agentId: 'A', targetId: 'original' }, file, expect.any(Function), expect.any(AbortSignal));
  click('B (Online)');
  expect(find('[title="Transfer"]')).toBeNull();
  expect(drop()).toBe(false);
});

it('keeps one persistent PreviewWorkspace across Files, Explorer, Collections and parked non-file views', async () => {
  agents[0].collections = [{ name: 'notes', items: [] }];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  await render();
  click('Open');
  const initialBody = find('#preview');
  const rendersAfterOpen = previewRenderCount;
  expect(initialBody?.textContent).toBe('/a.txt');

  // Switching across file navigators never unmounts or re-renders PreviewWorkspace.
  click('Collections');
  expect(host.querySelectorAll('#preview')).toHaveLength(1);
  expect(find('#preview')).toBe(initialBody);
  expect(find('#preview')?.closest('[style*="visibility: hidden"]')).toBeNull();

  click('Explorer');
  expect(find('#preview')).toBe(initialBody);
  expect(previewRenderCount).toBe(rendersAfterOpen);

  // Health telemetry churn (rtt_ms / last_seen) does not re-render PreviewWorkspace.
  agents = [{ ...agents[0], rtt_ms: 42, last_seen: 999 }, agents[1]];
  await render();
  expect(find('#preview')).toBe(initialBody);
  expect(previewRenderCount).toBe(rendersAfterOpen);

  // Refresh replaces the shared content, preserving the instance and host.
  click('Refresh preview');
  const refreshedBody = find('#preview');
  expect(refreshedBody).toBe(initialBody);

  // Visiting a non-file view parks the workbench offscreen (inert, no visibility:hidden)
  // instead of tearing down active PDFs/iframes, and returning unparks the same DOM node.
  click('Audit');
  expect(find('#audit')).toBeTruthy();
  expect(find('#preview')).toBe(refreshedBody);
  expect(find('[data-workbench-state]')?.getAttribute('data-workbench-state')).toBe('parked');
  expect(find('#preview')?.closest('[inert]')).toBeTruthy();
  expect(find('#preview')?.closest('[aria-hidden="true"]')).toBeTruthy();
  expect(find('#preview')?.closest('[style*="visibility: hidden"]')).toBeNull();

  click('Explorer');
  expect(find('#preview')).toBe(refreshedBody);
  expect(find('[data-workbench-state]')?.getAttribute('data-workbench-state')).toBe('visible');
  expect(find('#preview')?.closest('[inert]')).toBeNull();
  expect(find('#preview')?.textContent).toBe('/a.txt');
});

it('expands preview into Focus mode without unmounting navigators and restores on navigator switch or reveal', async () => {
  agents[0].collections = [{ name: 'notes', items: [] }];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  await render();
  const files = find('#files');
  const tree = find('#tree');
  click('Open');
  const preview = find('#preview');

  // Expand preview to 100%: left pane parks cleanly, preview & lists stay mounted.
  click('Expand preview');
  expect(find('#preview')).toBe(preview);
  expect(find('#files')).toBe(files);
  expect(find('#tree')).toBe(tree);
  expect(find('#files')?.closest('[inert]')).toBeTruthy();
  expect(find('[title="Restore split view"]')).toBeTruthy();

  // Visiting a non-file view and coming back to the same file view keeps Focus mode.
  click('Audit');
  click('Files');
  expect(find('#preview')).toBe(preview);
  expect(find('[title="Restore split view"]')).toBeTruthy();

  // Re-clicking the already-active file navigator in Sidebar restores the split view.
  click('Files');
  expect(find('#preview')).toBe(preview);
  expect(find('[title="Expand preview"]')).toBeTruthy();

  // Switching to a different navigator automatically restores the split view.
  click('Expand preview');
  expect(find('[title="Restore split view"]')).toBeTruthy();
  click('Explorer');
  expect(find('#preview')).toBe(preview);
  expect(find('#tree')?.dataset.active).toBe('true');
  expect(find('[title="Expand preview"]')).toBeTruthy();

  // Clicking the preview path breadcrumb also restores the split view.
  click('Expand preview');
  expect(find('#tree')?.dataset.active).toBe('false');
  click('Show containing folder in file browser');
  expect(find('#preview')).toBe(preview);
  expect(find('[title="Expand preview"]')).toBeTruthy();

  // Clicking the Add-to-collection trigger toggles the picker open and closed.
  click('Add to collection');
  expect(find('[role="dialog"]')).toBeTruthy();
  click('Add to collection');
  expect(find('[role="dialog"]')).toBeNull();
});

it('commits sidebar width once and recovers when transitionend is skipped', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  await render();
  const panel = find('.filebox-sidebar-panel')!;
  const slot = panel.parentElement!;
  const expanded = slot.style.width;
  click('Collapse sidebar');
  expect(slot.style.width).toBe(panel.style.width);
  expect(slot.style.width).not.toBe(expanded);
  click('Expand sidebar');
  expect(panel.style.width).toBe(expanded);
  expect(slot.style.width).not.toBe(expanded);
  act(() => { vi.advanceTimersByTime(500); });
  expect(slot.style.width).toBe(expanded);
  expect(document.body.classList.contains('sidebar-resizing')).toBe(false);
  expect(localStorage.getItem('filebox.sidebarCollapsed')).toBe('0');
});

it('keeps A’s preferred root through a temporary fallback and navigation on B', async () => {
  await render();
  click('Switch');
  expect(find('#position')?.textContent).toBe('alt:/');
  agents = [agent('A'), agent('B')];
  agents[0].roots[1].enabled = false;
  await render();
  expect(find('#position')?.textContent).toBe('data:/');
  click('B (Online)');
  click('Browse');
  expect(JSON.parse(localStorage.getItem('filebox.navPos')!).A.root).toBe('alt');
  agents = [agent('A'), agent('B')];
  await render();
  click('A (Online)');
  expect(find('#position')?.textContent).toBe('alt:/');
});

it('restores the preferred path when switching back after a fallback without a second storage record', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({ A: { root: 'alt', path: '/preferred' } }));
  agents[0].roots[1].enabled = false;
  vi.mocked(api.fsStat).mockResolvedValue({
    stat: { path: '/preferred', entry_type: 'directory', size: 0, modified: null, denied: false },
  });
  await render();
  agents = [agent('A'), agent('B')];
  agents[0].roots.reverse();
  await render();
  expect(find('#position')?.textContent).toBe('data:/');
  await act(async () => find('[title="Switch"]')!.click());
  expect(find('#position')?.textContent).toBe('alt:/preferred');
});

it('repairs a missing fallback folder without promoting it until the user navigates', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({ A: { root: 'alt', path: '/preferred' } }));
  localStorage.setItem('filebox.pathMemory', JSON.stringify({ 'A:data': '/work/missing' }));
  agents[0].roots[1].enabled = false;
  vi.mocked(api.fsStat).mockResolvedValueOnce({ stat: null }).mockResolvedValueOnce({
    stat: { path: '/work', entry_type: 'directory', size: 0, modified: null, denied: false },
  });
  await render();
  expect(find('#position')?.textContent).toBe('data:/work');
  expect(JSON.parse(localStorage.getItem('filebox.navPos')!).A).toEqual({ root: 'alt', path: '/preferred' });
  expect(JSON.parse(localStorage.getItem('filebox.pathMemory')!)['A:data']).toBe('/work');
  click('Browse');
  agents = [agent('A'), agent('B')];
  await render();
  expect(find('#position')?.textContent).toBe('data:/work');
  expect(JSON.parse(localStorage.getItem('filebox.navPos')!).A.root).toBe('data');
});

it('keeps the preferred path on Agent overload and validates again on return', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({ A: { root: 'data', path: '/work/good' } }));
  vi.mocked(api.fsStat).mockResolvedValueOnce({
    stat: null, error: 'agent_overloaded: file I/O queue is full',
  }).mockImplementation(async (_id, _root, path) => ({
    stat: { path, entry_type: 'directory', size: 0, modified: null, denied: false },
  }));
  await render();
  expect(JSON.parse(localStorage.getItem('filebox.navPos')!).A.path).toBe('/work/good');
  expect(api.fsStat).toHaveBeenCalledTimes(1);
  click('B (Online)');
  await act(async () => find('[title="A (Online)"]')!.click());
  expect(vi.mocked(api.fsStat).mock.calls.map(call => call[2])).toEqual(['/work/good', '/work/good']);
});

it('reconciles a missed upload once after reconnect even when all replay events are unrelated', async () => {
  vi.useFakeTimers();
  agents[0] = { ...agent('A'), capabilities: { temp_upload: true }, temp_root_name: 'temp', temp_target_id: 'original' };
  const list = vi.spyOn(api, 'fsList').mockResolvedValue({ items: [], next_cursor: null });
  await render();
  await act(async () => find('[title="Transfer"]')!.click());
  await act(async () => {
    const first = streams[0] as EventSource;
    first.onopen!(new Event('open'));
    await vi.advanceTimersByTimeAsync(100);
    expect(list).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain('a.txt');
    list.mockClear().mockResolvedValue({ items: [entries[0]], next_cursor: null });
    refresh.mockClear();
    first.onerror!(new Event('error'));
    await vi.advanceTimersByTimeAsync(2000);
    (streams[1] as EventSource).onopen!(new Event('open'));
    for (let i = 0; i < 256; i++) emit('temp_updated', { agent_id: 'B', req_id: String(i) });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(list).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('a.txt');
  expect(refresh).toHaveBeenCalledTimes(1);
});

vi.mock('./components/FileEntryList', () => ({
  FileEntryList: ({ rows, onRowClick }: import('./components/FileEntryList').FileEntryListProps) =>
    rows.map((row, i) => <button key={row.fullPath} title={row.fullPath} onClick={() => onRowClick(row, i)} />),
}));

it('cancels the old collection open across A → B → A, even if the transport ignores abort', async () => {
  agents[0].collections = [{ name: 'notes', items: [{ root: 'data', path: '/delayed.txt' }] }];
  let finish!: () => void;
  const pending = new Promise<Awaited<ReturnType<typeof api.fsStat>>>(resolve => {
    finish = () => resolve({
      stat: { path: '/delayed.txt', entry_type: 'file', size: 1, modified: null, denied: false },
    });
  });
  vi.mocked(api.fsStat).mockReturnValue(pending);
  await render();
  click('Collections');
  click('data/delayed.txt');
  const signal = vi.mocked(api.fsStat).mock.lastCall![3];
  click('B (Online)');
  click('A (Online)');
  click('Open');
  await act(async () => finish());
  expect(find('#preview')?.textContent).toBe('/a.txt');
  expect(signal?.aborted).toBe(true);
});

it('lets only the latest click open a preview when two collection stats resolve in reverse', async () => {
  agents[0].collections = [{ name: 'notes', items: ['/one.txt', '/two.txt'].map(path => ({ root: 'data', path })) }];
  const completions = new Map<string, () => void>();
  vi.mocked(api.fsStat).mockImplementation((_agent, _root, path) => new Promise(resolve => {
    completions.set(path, () => resolve({
      stat: { path, entry_type: 'file', size: 1, modified: null, denied: false },
    }));
  }));
  await render();
  click('Collections');
  click('data/one.txt');
  const firstSignal = vi.mocked(api.fsStat).mock.lastCall![3];
  click('data/two.txt');
  expect(firstSignal?.aborted).toBe(true);
  await act(async () => completions.get('/two.txt')!());
  await act(async () => completions.get('/one.txt')!());
  expect(find('#preview')?.textContent).toBe('/two.txt');
});

it('defers restore while offline and checks the saved path after reconnect', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({ A: { root: 'data', path: '/work/gone' } }));
  agents[0].status = 'offline';
  await render();
  expect(api.fsStat).not.toHaveBeenCalled();
  expect(find('#position')?.textContent).toBe('data:/work/gone');
  vi.mocked(api.fsStat).mockResolvedValueOnce({ stat: null, error: 'path_not_found: missing' })
    .mockResolvedValueOnce({
      stat: { path: '/work', entry_type: 'directory', size: 0, modified: null, denied: false },
    });
  agents = [agent('A'), agent('B')];
  await render();
  expect(find('#position')?.textContent).toBe('data:/work');
});

it('discards the old restore and preview when a root is remapped under the same name', async () => {
  localStorage.setItem('filebox.navPos', JSON.stringify({ A: { root: 'data', path: '/work/gone' } }));
  let finish!: () => void;
  vi.mocked(api.fsStat).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ stat: null, error: 'path_not_found: old path' });
  })).mockImplementation(async (_agent, _root, path) => ({
    stat: { path, entry_type: 'directory', size: 0, modified: null, denied: false },
  }));
  await render();
  click('Open');
  expect(find('#preview')?.textContent).toBe('/a.txt');
  const first = vi.mocked(api.fsStat).mock.calls[0][3];
  agents = [agent('A'), agent('B')];
  agents[0].resource_revision = 2;
  agents[0].roots[0].path_display = '/new';
  await render();
  expect(first?.aborted).toBe(true);
  // The workspace now owns the preview's stat, even with PreviewPane mocked.
  expect(vi.mocked(api.fsStat).mock.calls.map(call => call[2])).toEqual(['/work/gone', '/a.txt', '/work/gone']);
  expect(find('#preview')).toBeNull();
  await act(async () => finish());
  expect(JSON.parse(localStorage.getItem('filebox.navPos')!).A.path).toBe('/work/gone');
});

async function transfer() {
  agents[0] = { ...agent('A'), capabilities: { temp_upload: true }, temp_root_name: 'temp', temp_target_id: 'original' };
  const list = vi.spyOn(api, 'fsList').mockResolvedValue({ items: [], next_cursor: null });
  await render();
  return list;
}

it('reconciles the gap between a completed listing and the first SSE connection', async () => {
  vi.useFakeTimers();
  const list = await transfer();
  await act(async () => find('[title="Transfer"]')!.click());
  list.mockResolvedValue({ items: [entries[0]], next_cursor: null });
  await act(async () => {
    (streams[0] as EventSource).onopen!(new Event('open'));
    for (let i = 0; i < 256; i++) emit('temp_updated', { agent_id: 'B', req_id: String(i) });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('a.txt');
});

it('preserves FIFO and upload feedback across view changes', async () => {
  await transfer();
  let finish!: () => void;
  const upload = vi.spyOn(api, 'uploadTempFile').mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, size: 1, name: '1' });
  })).mockResolvedValue({ ok: true, size: 1, name: 'file' });
  function drop(...names: string[]) {
    const event = new Event('drop', { cancelable: true });
    const files = names.map(name => new File(['x'], name));
    Object.assign(event, { dataTransfer: { types: ['Files'], files } });
    window.dispatchEvent(event);
  }
  await act(async () => drop('1', '2'));
  click('Files');
  await act(async () => drop('3'));
  expect(upload).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(upload.mock.calls.map(call => call[1].name)).toEqual(['1', '2', '3']);
  expect(find('[role="status"]')?.textContent).toContain('2');
});

it('revokes deleted row controls if the read after cleanup fails', async () => {
  vi.useFakeTimers();
  const list = await transfer();
  list.mockResolvedValueOnce({ items: [entries[0]], next_cursor: null }).mockRejectedValue({ error: 'request_timeout' });
  vi.spyOn(api, 'cleanupTempFolder').mockResolvedValue({ ok: true, req_id: 'del', removed: 1, freed_bytes: 4 });
  await act(async () => find('[title="Transfer"]')!.click());
  expect(find('[aria-label="Copy path of a.txt"]')).not.toBeNull();
  await act(async () => find('[aria-label="Clean the temp folder"]')!.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(host.textContent).toContain('Could not list');
  expect(find('[aria-label="Copy path of a.txt"]')).toBeNull();
});

it('refreshes after partial cleanup even when the Agent reports failure', async () => {
  vi.useFakeTimers();
  const list = await transfer();
  list.mockResolvedValueOnce({ items: [entries[0]], next_cursor: null });
  vi.spyOn(api, 'cleanupTempFolder').mockRejectedValue({ error: 'temp_cleanup_too_large' });
  await act(async () => find('[title="Transfer"]')!.click());
  await act(async () => find('[aria-label="Clean the temp folder"]')!.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain('a.txt');
});

it.each([true, false])('only cancels a pending click if its item disappears (retained %s)', async retained => {
  const item = { root: 'data', path: '/waiting.txt' };
  agents[0].collections = [{ name: 'notes', items: [item] }];
  let finish!: () => void;
  vi.mocked(api.fsStat).mockImplementation((_agent, _root, path) => new Promise(resolve => {
    if (path === item.path) finish = () => resolve({
      stat: { path, entry_type: 'file', size: 2, modified: null, denied: false },
    });
  }));
  await render();
  click('Collections');
  click('data/waiting.txt');
  const resolveClick = finish;
  const signal = vi.mocked(api.fsStat).mock.lastCall![3];
  const other = { root: 'data', path: '/other.txt' };
  const items = retained ? [item, other] : [other];
  agents = [{ ...agents[0], collections: [{ name: 'notes', items }] }, agents[1]];
  await render();
  expect(signal?.aborted).toBe(!retained);
  await act(async () => resolveClick());
  expect(find('#preview')?.textContent).toBe(retained ? '/waiting.txt' : undefined);
});


it('restores the preferred Agent after a staggered Hub restart', async () => {
  agents = [];
  await render();
  agents = [agent('B')];
  await render();
  expect(localStorage.getItem('filebox.lastAgent')).toBe('A');
  expect(find('#files')).toBeNull();
  agents = [agent('B'), agent('A')];
  await render();
  expect(find('#files')).toBeTruthy();
  expect(localStorage.getItem('filebox.lastAgent')).toBe('A');
});

it('dismisses a collection picker when its preview root or login changes', async () => {
  agents[0].collections = [{ name: 'notes', items: [] }];
  await render();
  for (const change of ['remap', 'login']) {
    click('Open');
    click('Add to collection');
    expect(find('[role="dialog"]')).toBeTruthy();
    if (change === 'remap') {
      const roots = agents[0].roots.map(r => ({ ...r, path_display: '/another' }));
      agents = [{ ...agents[0], roots }, agents[1]];
    } else act(() => rotateSession());
    await render();
    expect(find('[role="dialog"]')).toBeNull();
  }
});
