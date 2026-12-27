import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cancelRequest, workspaceSearch, type AgentInfo } from '../api/client';
import { useSse } from '../state/events';
import { WorkspaceSearch } from './WorkspaceSearch';

vi.mock('../state/events', () => ({ useSse: vi.fn() }));
vi.mock('../api/client', () => ({
  cancelRequest: vi.fn(), workspaceSearch: vi.fn(), friendlyMessage: () => 'Failed',
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function render(id: string, isMobile = false, open = true, onClose = vi.fn()) {
  const agent = { id, roots: [{ name: 'data', enabled: true }] } as AgentInfo;
  act(() => root.render(
    <StrictMode>
      <WorkspaceSearch key={id} agent={agent} isMobile={isMobile} open={open} onClose={onClose} />
    </StrictMode>,
  ));
}

function submit() {
  const action = [...host.querySelectorAll('button')].find(button =>
    button.textContent === 'Search' || button.textContent === 'Cancel');
  act(() => action!.click());
}

function progress(id: string, nonce?: string) {
  const [onEvent] = vi.mocked(useSse).mock.lastCall!;
  act(() => onEvent({ event: 'progress', data: {
    phase: 'search', req_id: id, client_nonce: nonce, message: 'Scanning ' + id,
  } }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(workspaceSearch).mockImplementation(() => new Promise(() => {}));
  vi.mocked(cancelRequest).mockResolvedValue({ ok: true });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  localStorage.clear();
});

it('keeps the mobile search fields compact when opening content options', () => {
  render('A', true);
  for (const label of ['Content', 'Options']) {
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith(label));
    act(() => button!.click());
  }
  const fields = host.querySelectorAll('input');
  expect(fields).toHaveLength(6);
  for (const field of fields) {
    expect(field.style.fontSize).toBe('12.5px');
    expect(field.style.fontWeight).toBe('400');
    expect(field.style.fontFamily).not.toContain('mono');
    expect(field.parentElement?.style.height).toBe('28px');
  }
  expect(host.querySelector('select')?.style.fontSize).toBe('12.5px');
});

it('keeps progress and cancellation bound to the same request across both real panels', () => {
  render('A');
  submit();
  const [, query, signal] = vi.mocked(workspaceSearch).mock.calls[0];
  progress('other', 'wrong-nonce');
  expect(host.textContent).not.toContain('Scanning other');
  progress('ours', query.client_nonce);
  render('A', false, false);
  render('A', true);
  expect(host.textContent).toContain('Scanning ours');
  expect(signal?.aborted).toBe(false);
  act(() => { vi.advanceTimersByTime(8000); });
  expect(host.textContent).toContain('Still running');
  render('A');
  expect(workspaceSearch).toHaveBeenCalledTimes(1);
  expect(cancelRequest).not.toHaveBeenCalled();
  submit();
  expect(signal?.aborted).toBe(true);
  expect(cancelRequest).toHaveBeenCalledExactlyOnceWith('A', 'ours');
  render('B');
  expect(cancelRequest).toHaveBeenCalledTimes(1);
});

it('rejects late results and progress after cancel, and cancels a live search on agent change', async () => {
  let finish!: () => void;
  vi.mocked(workspaceSearch).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ result: { hits: [], truncated: false, scanned: 100 } });
  }));
  render('A');
  submit();
  progress('old', vi.mocked(workspaceSearch).mock.calls[0][1].client_nonce);
  submit();
  submit();
  const [, query, signal] = vi.mocked(workspaceSearch).mock.calls[1];
  progress('new', query.client_nonce);
  progress('old');
  await act(async () => finish());
  expect(host.textContent).toContain('Scanning new');
  expect(host.textContent).not.toContain('No matches');
  render('B');
  expect(signal?.aborted).toBe(true);
  expect(cancelRequest).toHaveBeenLastCalledWith('A', 'new');
  expect(host.textContent).not.toContain('Scanning new');
});

it('restores selection when the desktop window unmounts mid-drag', () => {
  document.body.style.userSelect = 'text';
  try {
    render('A');
    const header = host.querySelector('[title="Drag to move"]')!;
    act(() => { header.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true })); });
    expect(document.body.style.userSelect).toBe('none');
    render('A', true);
    expect(document.body.style.userSelect).toBe('text');
  } finally {
    document.body.style.userSelect = '';
  }
});


it.each(['pending', 'published'])('invalidates %s hits only for the searched mapping', async stage => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const preview = vi.fn();
  const show = (mapping: string, other: string) => {
    const agent: AgentInfo = {
      id: 'A', name: 'A', status: 'online', last_seen: 0, rtt_ms: null, inflight: 0,
      resource_revision: 1, pending_resource_update: false, last_config_error: null,
      collections_revision: 1, pending_collections_update: false, collections: [],
      roots: [
        { name: 'data', enabled: true, path_display: mapping, pinned_folders: [] },
        { name: 'other', enabled: true, path_display: other, pinned_folders: [] },
      ],
    };
    act(() => root.render(
      <WorkspaceSearch key={agent.id} agent={agent} isMobile={false} open
        onClose={vi.fn()} onPreviewFile={preview} />,
    ));
  };
  let finish!: () => void;
  const hit = { root: 'data', path: '/old.txt', context: [] };
  vi.mocked(workspaceSearch).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ result: { hits: [hit], scanned: 1, truncated: false } });
  }));
  try {
    show('/before', '/unrelated');
    submit();
    const [, query, signal] = vi.mocked(workspaceSearch).mock.calls[0];
    progress('active', query.client_nonce);
    if (stage === 'published') await act(async () => finish());
    show('/before', '/another');
    expect(signal?.aborted).toBe(false);
    if (stage === 'published') expect(host.textContent).toContain('old.txt');
    show('/replacement', '/another');
    if (stage === 'pending') {
      expect(signal?.aborted).toBe(true);
      expect(cancelRequest).toHaveBeenCalledExactlyOnceWith('A', 'active');
      show('/before', '/another');
      await act(async () => finish());
    }
    expect(host.textContent).toContain('Search root changed');
    expect(host.querySelector('[aria-label="Open in preview pane"]')).toBeNull();
    expect(host.textContent).not.toContain('old.txt');
  } finally {
    vi.unstubAllGlobals();
  }
});


it.each([true, false])('does not submit composition and consumes Escape within search (mobile=%s)', mobile => {
  const close = vi.fn();
  render('A', mobile, true, close);
  const input = host.querySelector('input')!;
  function press(key: string, isComposing = false) {
    const event = new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(event); });
    return event;
  }
  press('Enter', true);
  press('Escape', true);
  expect(workspaceSearch).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(press('Escape').defaultPrevented).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});
