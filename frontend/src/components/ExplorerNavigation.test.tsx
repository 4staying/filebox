import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fsList } from '../api/client';
import { ExplorerView } from './ExplorerView';
import { entryFromBasename } from './fileListShared';

vi.mock('../api/client', () => ({ fsList: vi.fn(), friendlyMessage: () => 'An unexpected error occurred.' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots = [{ name: 'r', path_display: '/work', enabled: true, pinned_folders: [] }];
const folder = (name: string) => ({ ...entryFromBasename(name), entry_type: 'directory' as const });
const navigate = vi.fn();
const preview = vi.fn();
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1_000_000);
  vi.mocked(fsList).mockImplementation(async (_, __, path) => ({
    items: path === '/' ? [folder('a'), folder('b')]
      : Array.from({ length: 50 }, (_, i) => entryFromBasename(`${path.slice(1)}${i}.md`)),
    next_cursor: null,
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(path: string, active = true, nonce?: number, rootName = 'r') {
  await act(async () => root.render(
    <ExplorerView agentId="agent" roots={rootName === 'r' ? roots : [...roots, { ...roots[0], name: rootName, path_display: '/s' }]} active={active}
      currentDir={{ root: rootName, path }} onNavigateDir={navigate} onFileSelect={preview}
      locateRequest={nonce ? { nonce } : null} />,
  ));
}
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const selected = () => host.querySelector('[role="treeitem"][aria-selected="true"]')?.getAttribute('title');
async function click(label: string) {
  await act(async () => button(label)!.click());
}
function scroll(top: number) {
  const list = host.querySelector<HTMLElement>('[role="tree"] > div')!;
  act(() => {
    list.scrollTop = top;
    list.dispatchEvent(new Event('scroll'));
  });
}

it('reveals Files navigation on show, respects a manual fold and re-arms on explicit locate', async () => {
  await render('/a', false);
  expect(fsList).not.toHaveBeenCalled();
  await render('/a');
  expect(selected()).toBe('/work/a');
  await click('Collapse current folder a');
  await render('/a');
  expect(button('Expand a')).toBeTruthy();
  await render('/a', true, 1);
  expect(button('Collapse a')).toBeTruthy();
  expect(host.textContent).toContain('Located the folder.');
  expect(fsList).toHaveBeenCalledTimes(2);
});
it('tracks the visible branch without navigating and keeps a file selected on the Files echo', async () => {
  await render('/b');
  await render('/a');
  scroll(60 * 30);
  expect(button('Go to r/b')).toBeTruthy();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLElement>('[title="/work/b/b8.md"]')!.click());
  expect(navigate).toHaveBeenCalledWith('r', '/b');
  expect(preview).toHaveBeenCalledOnce();
  await render('/b');
  expect(selected()).toBe('/work/b/b8.md');
  await click('Collapse other folders');
  await click('Go to r/');
  await render('/');
  expect(button('Expand a')).toBeTruthy();
  expect(button('Collapse b')).toBeTruthy();
  expect(selected()).toBe('/work');
});

const list = () => host.querySelector<HTMLElement>('[role="tree"] > div')!;
const byText = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text);
const files = (n: number, base = 0) => Array.from({ length: n }, (_, i) => entryFromBasename(`file${base + i}.md`));
const calls = () => vi.mocked(fsList).mock.calls.map(c => c[2]);
type Page = Awaited<ReturnType<typeof fsList>>;
function deferredPage() {
  let resolve!: (page: Page) => void;
  const promise = new Promise<Page>(done => { resolve = done; });
  return { promise, resolve };
}

it('keeps the clicked folder at the same pixel when a slow sibling above finishes', async () => {
  const slow = deferredPage();
  vi.mocked(fsList).mockImplementation(async (_, __, path) => path === '/a' ? slow.promise
    : { items: path === '/' ? [folder('a'), folder('b')] : files(25), next_cursor: null });
  await render('/');
  await click('Expand a');
  await render('/a');
  await click('Expand b');
  await render('/b');
  expect(selected()).toBe('/work/b');
  const offset = list().scrollTop;
  await act(async () => slow.resolve({ items: files(200), next_cursor: null }));
  expect(list().scrollTop - offset).toBe(199 * 30);
  expect(selected()).toBe('/work/b');
  expect(button('Go to r/b')).toBeTruthy();
});

it('follows the parent cursor before revealing a folder on page two', async () => {
  vi.mocked(fsList).mockImplementation(async (_, __, path, _limit, cursor) => {
    if (path !== '/') return { items: files(10), next_cursor: null };
    if (cursor) return { items: [folder('z')], next_cursor: null };
    return { items: Array.from({ length: 200 }, (_, i) => folder('a' + i)), next_cursor: 'a99' };
  });
  await render('/z', true, 1);
  expect(calls()).toEqual(['/', '/', '/z']);
  expect(vi.mocked(fsList).mock.calls[1][4]).toBe('a99');
  expect(selected()).toBe('/work/z');
  expect(host.textContent).toContain('Located the folder.');
});

it('refreshes 19,800 loaded files and their parent without evicting the target', async () => {
  vi.mocked(fsList).mockImplementation(async (_, __, path, limit = 200, cursor) => {
    if (path === '/') return { items: [folder('a')], next_cursor: null };
    if (path === '/a') return { items: [folder('b')], next_cursor: null };
    const base = Number(cursor || 0);
    const count = Math.min(limit, 19800 - base);
    return { items: files(count, base), next_cursor: base + count >= 19800 ? null : String(base + count) };
  });
  await render('/a/b');
  for (let i = 1; i < 99; i++) {
    scroll((200 * i - 4) * 30);
    await act(async () => byText('Load 200 more…')!.click());
  }
  scroll(13500 * 30 + 7);
  const pos = list().scrollTop;
  const before = calls().length;
  await act(async () => host.querySelector<HTMLButtonElement>('[title="Refresh selected folder and its parent"]')!.click());
  expect(calls().slice(before)).toContain('/a');
  expect(vi.mocked(fsList).mock.calls.slice(before).every(c => !c[6]?.aborted)).toBe(true);
  expect(host.textContent).toContain('Refresh complete.');
  expect(list().scrollTop).toBe(pos);
  scroll(0);
  expect(button('Collapse b')).toBeTruthy();
  expect(host.querySelector('[title="19800 items loaded"]')).toBeTruthy();
}, 30000);

it('does not speculate below a missing folder in a warm root', async () => {
  await render('/a');
  await render('/missing' + '/new'.repeat(63), true, 88);
  expect(calls()).toEqual(['/', '/a']);
  expect(button('Collapse a')).toBeTruthy();
});
it('does not reserve hidden branches on a cold miss', async () => {
  await render('/missing' + '/new'.repeat(63), true, 88);
  expect(calls()).toEqual(['/']);
  expect(host.textContent).toContain('Located the nearest available folder.');
  await click('Dismiss Explorer message');
  expect(host.textContent).toContain('1 open');
});
it('keeps existing work on a failed search under a second root', async () => {
  await render('/a');
  await render('/missing' + '/new'.repeat(62), true, 88, 's');
  expect(calls()).toEqual(['/', '/a', '/']);
  expect(selected()).toBe('/s');
  // The first root's children are outside the virtual list's overscan.
  scroll(0);
  expect(button('Collapse a')).toBeTruthy();
});

it('cancels an initial ancestor load and permits a clean re-expansion', async () => {
  const slow = deferredPage();
  vi.mocked(fsList).mockImplementationOnce(() => slow.promise);
  await render('/a/b/c/d', true, 1);
  await act(async () => byText('Cancel')!.click());
  expect(vi.mocked(fsList).mock.calls[0][6]?.aborted).toBe(true);
  expect(button('Expand r')).toBeTruthy();
  await click('Expand r');
  await act(async () => slow.resolve({ items: [folder('stale')], next_cursor: null }));
  expect(button('Expand stale')).toBeNull();
  expect(button('Expand a')).toBeTruthy();
});

it('does not dispatch queued descendants after ancestor cancellation', async () => {
  vi.mocked(fsList).mockImplementation(async (_, __, _path, _limit, _cursor, _dirs, signal) =>
    new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('abort', 'AbortError')))));
  await render('/a/b/c/d', true, 1);
  const before = calls();
  await act(async () => byText('Cancel')!.click());
  expect(calls()).toEqual(before);
  expect(calls()).toEqual(['/']);
});

it('keeps a surviving file visible when Collapse others removes the first visible row', async () => {
  vi.mocked(fsList).mockImplementation(async (_, __, path) => ({
    items: path === '/' ? [folder('a'), ...files(150)] : files(60, 1000), next_cursor: null,
  }));
  await render('/a');
  scroll(57 * 30);
  await act(async () => host.querySelector<HTMLElement>('[title="/work/file0.md"]')!.click());
  await render('/');
  expect(selected()).toBe('/work/file0.md');
  await click('Collapse other folders');
  expect(list().scrollTop).toBe(0);
  expect(host.querySelector('[title="/work/file0.md"]')).toBeTruthy();
});

it.each([true, false])('distinguishes a Files round trip from simply hiding the tree (navigate=%s)', async changed => {
  await render('/a');
  await click('Collapse a');
  await render('/a', false);
  if (changed) await render('/b', false);
  await render('/a', false);
  expect(calls()).toEqual(['/', '/a']);
  await render('/a');
  expect(button(changed ? 'Collapse a' : 'Expand a')).toBeTruthy();
});

it('updates the trail in the same commit as a jump above a large expanded subtree', async () => {
  await render('/a');
  await render('/b');
  expect(button('Go to r/b')).toBeTruthy();
  await click('Go to r/');
  await render('/');
  expect(list().scrollTop).toBe(0);
  expect(selected()).toBe('/work');
  expect(button('Collapse current folder r')).toBeTruthy();
});

it('cancels queued children before either refresh slot is released', async () => {
  const refreshA = deferredPage();
  const refreshRoot = deferredPage();
  const children = ['x', 'y', 'z'].map(folder);
  vi.mocked(fsList)
    .mockResolvedValueOnce({ items: [folder('a')], next_cursor: null })
    .mockResolvedValueOnce({ items: children, next_cursor: null })
    .mockImplementationOnce(() => refreshA.promise)
    .mockImplementationOnce(() => refreshRoot.promise);
  await render('/a');
  await act(async () => host.querySelector<HTMLButtonElement>('[title="Refresh selected folder and its parent"]')!.click());
  for (const name of ['x', 'y', 'z']) await click('Expand ' + name);
  expect(calls()).toEqual(['/', '/a', '/a', '/']);
  const cancelA = list().querySelectorAll<HTMLButtonElement>('[role="status"] button')[1];
  await act(async () => cancelA.click());
  await act(async () => {
    refreshRoot.resolve({ items: [folder('a')], next_cursor: null });
    refreshA.resolve({ items: [], next_cursor: null });
  });
  expect(calls()).toEqual(['/', '/a', '/a', '/']);
  for (const name of ['x', 'y', 'z']) expect(button('Expand ' + name)).toBeTruthy();
});

it('leaves the old listing intact when a multi-page refresh is cancelled', async () => {
  const slow = deferredPage();
  let refreshing = false;
  vi.mocked(fsList).mockImplementation(async (_, __, _path, _limit, cursor) => {
    if (refreshing && cursor) return slow.promise;
    if (refreshing) return { items: files(1000, 3000), next_cursor: 'more' };
    const base = Number(cursor || 0);
    return { items: files(200, base), next_cursor: base < 1000 ? String(base + 200) : null };
  });
  await render('/');
  for (let i = 1; i <= 5; i++) {
    scroll((200 * i - 4) * 30);
    await act(async () => byText('Load 200 more…')!.click());
  }
  refreshing = true;
  await act(async () => host.querySelector<HTMLButtonElement>('[title="Refresh selected folder and its parent"]')!.click());
  expect(host.textContent).toContain('1000 / 1200');
  await act(async () => byText('Cancel')!.click());
  await act(async () => slow.resolve({ items: files(200, 4000), next_cursor: null }));
  expect(host.textContent).toContain('file1000.md');
  scroll(0);
  expect(host.textContent).toContain('file0.md');
  expect(button('Collapse r')).toBeTruthy();
});

it('cancels automatic paging without losing the loaded prefix or restarting on telemetry', async () => {
  const page = deferredPage();
  vi.mocked(fsList)
    .mockResolvedValueOnce({ items: [folder('a')], next_cursor: 'a' })
    .mockImplementationOnce(() => page.promise);
  await render('/z', true, 3);
  expect(host.textContent).toContain('Finding folder');
  await act(async () => byText('Cancel')!.click());
  expect(vi.mocked(fsList).mock.calls[1][6]?.aborted).toBe(true);
  await act(async () => page.resolve({ items: [folder('z')], next_cursor: null }));
  await render('/z', true, 3);
  expect(calls()).toEqual(['/', '/']);
  expect(button('Expand a')).toBeTruthy();
  expect(button('Expand z')).toBeNull();
  expect(byText('Load 200 more…')).toBeTruthy();
});

it('ignores late listings from a different agent with the same root', async () => {
  const old = deferredPage();
  vi.mocked(fsList).mockImplementationOnce(() => old.promise);
  await render('/a');
  await act(async () => root.render(<ExplorerView agentId="new" roots={roots} active
    currentDir={{ root: 'r', path: '/b' }} onNavigateDir={navigate} onFileSelect={preview} />));
  expect(vi.mocked(fsList).mock.calls[0][6]?.aborted).toBe(true);
  await act(async () => old.resolve({ items: [folder('stale')], next_cursor: null }));
  expect(selected()).toBe('/work/b');
  expect(host.textContent).not.toContain('stale');
});

it('drops unreachable branches and aborts their pending requests when a parent refresh removes them', async () => {
  const late = deferredPage();
  await render('/a');
  vi.mocked(fsList).mockImplementationOnce(() => late.promise)
    .mockResolvedValueOnce({ items: [folder('b')], next_cursor: null });
  await act(async () => host.querySelector<HTMLButtonElement>('[title="Refresh selected folder and its parent"]')!.click());
  expect(vi.mocked(fsList).mock.calls[2][6]?.aborted).toBe(true);
  await act(async () => late.resolve({ items: files(20), next_cursor: null }));
  if (button('Dismiss Explorer message')) await click('Dismiss Explorer message');
  expect(host.textContent).toContain('1 open');
  expect(button('Expand b')).toBeTruthy();
});

it('folds cold offscreen leaves past 64 open folders without moving the clicked row', async () => {
  vi.mocked(fsList).mockImplementation(async (_, __, path) => ({
    items: path === '/' ? Array.from({ length: 90 }, (_, i) => folder('dir' + i)) : files(1),
    next_cursor: null,
  }));
  await render('/');
  for (let i = 0; i < 70; i++) {
    const index = 1 + i + Math.min(i, 63);
    const top = Math.max(0, (index - 5) * 30);
    scroll(top);
    await click('Expand dir' + i);
    await render('/dir' + i);
    expect(list().scrollTop).toBe(top - (i >= 63 ? 30 : 0));
    expect(selected()).toBe('/work/dir' + i);
  }
  expect(host.textContent).toContain('64 open');
  scroll(0);
  expect(button('Expand dir0')).toBeTruthy();
  expect(button('Collapse dir7')).toBeTruthy();
}, 15000);

it('reveals a failed automatic page and retries a stale cursor from the start', async () => {
  // If the cursor entry disappears, the Agent can return the first page
  // again, potentially with a different next cursor.
  const entries = Array.from({ length: 200 }, (_, i) => folder('d' + i));
  vi.mocked(fsList)
    .mockResolvedValueOnce({ items: entries, next_cursor: 'd199' })
    .mockResolvedValueOnce({ items: entries.slice(0, 199), next_cursor: 'd198' })
    .mockResolvedValueOnce({ items: [folder('z')], next_cursor: null });
  await render('/z', true, 7);
  expect(calls()).toEqual(['/', '/']);
  expect(list().querySelector('[role="alert"]')?.textContent).toContain('changed');
  await act(async () => byText('Retry')!.click());
  expect(vi.mocked(fsList).mock.calls[2][4]).toBeUndefined();
  expect(selected()).toBe('/work/z');
});

it('exposes cancellation while waiting on an offscreen ancestor of the Files target', async () => {
  const slow = deferredPage();
  vi.mocked(fsList)
    .mockResolvedValueOnce({ items: Array.from({ length: 150 }, (_, i) => folder('d' + i)), next_cursor: null })
    .mockImplementationOnce(() => slow.promise);
  await render('/d140/nested');
  expect(host.textContent).toContain('Finding folder');
  await act(async () => byText('Cancel')!.click());
  expect(vi.mocked(fsList).mock.calls[1][6]?.aborted).toBe(true);
  await act(async () => slow.resolve({ items: [folder('nested')], next_cursor: null }));
  expect(calls()).toEqual(['/', '/d140']);
});
