import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { markAgentConnected, markAgentDisconnected } from '../state/agentReconnect';
import { FileBrowser } from './FileBrowser';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(api, 'fsList').mockResolvedValue({ items: [], next_cursor: null });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(width: number, desktopOpen: boolean) {
  vi.stubGlobal('innerWidth', width);
  localStorage.setItem('filebox.treeOpen', desktopOpen ? '1' : '0');
  await act(async () => root.render(
    <FileBrowser
      agentId="A"
      roots={[{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }]}
      selectedRoot="data"
      currentPath="/"
      onApplyNav={vi.fn()}
      onSwitchRoot={vi.fn()}
      onFileSelect={vi.fn()}
    />,
  ));
}

async function resize(width: number) {
  vi.stubGlobal('innerWidth', width);
  await act(async () => { window.dispatchEvent(new Event('resize')); });
}

const treeButton = () => host.querySelector<HTMLButtonElement>('button[title$="directory tree"][aria-pressed]')!;

it('aligns each mobile filter and path editor with its own controls', async () => {
  await mount(320, false);
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  await act(async () => button('Search and filter files').click());
  const field = host.querySelector<HTMLInputElement>('#file-filter-panel input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'notes');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const date = button('Filter by modification date');
  await act(async () => date.click());
  const shortcut = [...host.querySelectorAll('button')].find(b => b.textContent === 'Past week')!;
  await act(async () => shortcut.click());
  const height = field.parentElement!.style.height;
  expect(height).toBe('28px');
  for (const action of [date, button('Clear name filter'), button('Clear date filter')]) {
    expect(action.style.height).toBe(height);
  }
  await act(async () => date.click());
  await act(async () => host.querySelector<HTMLElement>('[title="Edit path"]')!.click());
  const path = host.querySelector<HTMLInputElement>('input[placeholder="/path/to/directory"]')!;
  expect(path.parentElement!.style.height).toBe('20px');
  expect(button('Cancel editing path').style.height).toBe(path.parentElement!.style.height);
});

it('starts each mobile visit closed and keeps the desktop tree docked', async () => {
  await mount(1200, true);
  expect(treeButton().ariaPressed).toBe('true');
  await resize(390);
  expect(treeButton().ariaPressed).toBe('false');
  await act(async () => treeButton().click());
  expect(treeButton().ariaPressed).toBe('true');
  await resize(1200);
  expect(treeButton().ariaPressed).toBe('true');
  await resize(390);
  expect(treeButton().ariaPressed).toBe('false');
  await resize(1200);
  expect(localStorage.getItem('filebox.treeOpen')).toBe('1');
});

it.each([true, false])('keeps desktop preference %s on a mobile first load', async open => {
  await mount(390, open);
  expect(treeButton().ariaPressed).toBe('false');
  if (!open) await act(async () => treeButton().click());
  await resize(1200);
  expect(treeButton().ariaPressed).toBe(String(open));
  expect(localStorage.getItem('filebox.treeOpen')).toBe(open ? '1' : '0');
  await act(async () => treeButton().click());
  expect(localStorage.getItem('filebox.treeOpen')).toBe(open ? '0' : '1');
});

it('strict effect replay should reload an aborted root', async () => {
  localStorage.setItem('filebox.treeOpen', '1');
  vi.stubGlobal('innerWidth', 1200);
  vi.mocked(api.fsList).mockImplementation(async (_agent, _root, _path, _limit, _cursor, dirsOnly, signal) => {
    await Promise.resolve();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return {
      items: dirsOnly ? [{ entry_type: 'directory', name: 'successful', denied: false, size: 0, modified: null }] : [],
      next_cursor: null,
    };
  });
  await act(async () => root.render(
    <StrictMode>
      <FileBrowser agentId="A" selectedRoot="data" currentPath="/"
        roots={[{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }]}
        onApplyNav={vi.fn()} onSwitchRoot={vi.fn()} onFileSelect={vi.fn()} />
    </StrictMode>,
  ));
  expect(host.querySelector('[aria-label="Directory tree"]')?.textContent).toContain('successful');
});

it('recovers an exhausted offline listing once when the same directory comes online', async () => {
  vi.useFakeTimers();
  const show = (offline: boolean) => act(async () => root.render(
    <FileBrowser agentId="A" offline={offline} selectedRoot="data" currentPath="/valid"
      roots={[{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }]}
      onApplyNav={vi.fn()} onSwitchRoot={vi.fn()} onFileSelect={vi.fn()} />,
  ));
  try {
    vi.mocked(api.fsList).mockRejectedValue({ status: 503, error: 'backend_offline' });
    await show(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(62000); });
    const attempts = vi.mocked(api.fsList).mock.calls.length;
    vi.mocked(api.fsList).mockResolvedValue({ items: [], next_cursor: null });
    await show(false);
    await show(false);
    expect(host.textContent).not.toContain('Retry');
    expect(api.fsList).toHaveBeenCalledTimes(attempts + 1);
  } finally {
    vi.useRealTimers();
  }
});


it('replaces a listing on root remap and ignores the former mapping’s late response', async () => {
  vi.stubGlobal('innerWidth', 1200);
  localStorage.setItem('filebox.treeOpen', '0');
  const show = (mapping: string) => act(async () => root.render(
    <FileBrowser agentId="A" selectedRoot="data" currentPath="/"
      roots={[{ name: 'data', enabled: true, path_display: mapping, pinned_folders: [] }]}
      onApplyNav={vi.fn()} onSwitchRoot={vi.fn()} onFileSelect={vi.fn()} />,
  ));
  let finish!: () => void;
  const page = (name: string) => ({
    items: [{ name, entry_type: 'file' as const, denied: false, size: 1, modified: null }],
    next_cursor: null,
  });
  const list = vi.mocked(api.fsList).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(page('old.txt'));
  })).mockResolvedValue(page('new.txt'));
  await show('/old');
  await show('/new');
  expect(list.mock.calls[0][6]?.aborted).toBe(true);
  await act(async () => finish());
  await show('/new');
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('new.txt');
  expect(host.textContent).not.toContain('old.txt');
});


it('recovers once if the last offline attempt fails after reconnect', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('innerWidth', 1200);
  localStorage.setItem('filebox.treeOpen', '0');
  const offlineError = { error: 'backend_offline', status: 503 };
  let fail!: () => void;
  const list = vi.mocked(api.fsList).mockRejectedValueOnce(offlineError).mockRejectedValueOnce(offlineError)
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(offlineError); }));
  const show = (offline: boolean) => act(async () => root.render(
    <FileBrowser agentId="A" offline={offline} selectedRoot="data" currentPath="/"
      roots={[{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }]}
      onApplyNav={vi.fn()} onSwitchRoot={vi.fn()} onFileSelect={vi.fn()} />,
  ));
  try {
    await show(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(list).toHaveBeenCalledTimes(3);
    await show(false);
    expect(list).toHaveBeenCalledTimes(3);
    await act(async () => fail());
    await show(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(list).toHaveBeenCalledTimes(4);
    expect(host.textContent).not.toContain('Retry');
  } finally {
    vi.useRealTimers();
  }
});


it.each(['events', 'registration'])('recovers without an offline render via %s', async source => {
  vi.useFakeTimers();
  vi.stubGlobal('innerWidth', 1200);
  localStorage.setItem('filebox.treeOpen', '0');
  const list = vi.mocked(api.fsList);
  const show = (id: string) => act(async () => root.render(
    <FileBrowser agentId="A" registrationId={id} selectedRoot="data" currentPath="/"
      roots={[{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }]}
      onApplyNav={vi.fn()} onSwitchRoot={vi.fn()} onFileSelect={vi.fn()} />,
  ));
  try {
    markAgentConnected('A');
    for (let i = 0; i < 3; i++) list.mockRejectedValueOnce({ error: 'backend_offline', status: 503 });
    await show('first');
    expect(list).toHaveBeenCalledTimes(3);
    if (source === 'events') {
      await act(async () => { markAgentDisconnected('A'); markAgentConnected('A'); });
    } else await show('second');
    expect(list).toHaveBeenCalledTimes(4);
    expect(host.textContent).not.toContain('Retry');
  } finally {
    markAgentDisconnected('A');
    vi.useRealTimers();
  }
});
