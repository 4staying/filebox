import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { rotateSession } from '../state/sessionScope';
import { PreviewController } from '../state/preview/controller';
import { CollectionsView } from './CollectionsView';

const path = '/recovered.txt';
const stat = { path, entry_type: 'file' as const, size: 1, modified: null, denied: false };
const agent = {
  id: 'A', name: 'A', status: 'online', last_seen: 0, rtt_ms: null, inflight: 0,
  resource_revision: 1, pending_resource_update: false, last_config_error: null,
  collections_revision: 1, pending_collections_update: false,
  roots: [{ name: 'data', enabled: true, path_display: '/data', pinned_folders: [] }],
  collections: [{ name: 'notes', items: [{ root: 'data', path }] }],
} satisfies api.AgentInfo;
let root: Root;
let host: HTMLDivElement;
const select = vi.fn();
const reportUnavailable = vi.fn();
const show = (visible = true, previewVisible = true) => act(async () => root.render(visible && (
  <CollectionsView agent={agent} onFileSelect={select}
    previewTabs={{ ...new PreviewController(new AbortController().signal).get(), visible: previewVisible, reportUnavailable }}
    onOpenInFiles={vi.fn()} onRefresh={vi.fn()} />
)));
const click = () => act(async () => host.querySelector<HTMLElement>('[title="data/recovered.txt"]')!.click());

beforeEach(() => {
  rotateSession();
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  select.mockClear();
  reportUnavailable.mockClear();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('aligns the mobile collection picker and actions with the new collection field', async () => {
  vi.stubGlobal('innerWidth', 375);
  await show();
  const picker = host.querySelector<HTMLSelectElement>('select[aria-label="Collection"]')!;
  expect(picker.value).toBe('notes');
  expect(picker.style.appearance).toBe('none');
  expect(picker.parentElement?.querySelector('svg')?.style.pointerEvents).toBe('none');
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label)!;
  const toolbar = button('+ New').parentElement!;
  const closedPadding = toolbar.style.paddingBottom;
  act(() => button('+ New').click());
  const field = host.querySelector('input[placeholder="New collection name"]')!;
  expect(picker.style.height).toBe('24px');
  expect(field.parentElement?.style.height).toBe(picker.style.height);
  for (const label of ['+ New', 'Delete', 'Create']) {
    expect(button(label).style.height).toBe(picker.style.height);
  }
  act(() => button('+ New').click());
  expect(toolbar.style.paddingBottom).toBe(closedPadding);
});

it.each([false, true])('unblocks expired negative rows in the actual list (re-entry %s)', async reenter => {
  const probe = vi.spyOn(api, 'fsStat').mockResolvedValueOnce({ stat: null, error: 'path_not_found' });
  if (reenter) probe.mockResolvedValueOnce({ stat: null, error: 'agent_overloaded' });
  probe.mockResolvedValue({ stat });
  await show();
  await click();
  expect(probe).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
  if (reenter) await show(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
  if (reenter) await show();
  await click();
  expect(probe).toHaveBeenCalledTimes(reenter ? 3 : 2);
  expect(select).toHaveBeenCalledWith('data', path, expect.objectContaining({ size: 1 }));
});

it('does not let a late background miss replace a successful click', async () => {
  let finish!: () => void;
  const probe = vi.spyOn(api, 'fsStat').mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ stat: null, error: 'path_not_found' });
  })).mockResolvedValue({ stat });
  await show();
  await click();
  await act(async () => finish());
  await click();
  expect(probe).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledTimes(2);
});


it('rechecks previously missing files after authentication changes', async () => {
  const probe = vi.spyOn(api, 'fsStat')
    .mockResolvedValueOnce({ stat: null, error: 'path_not_found' })
    .mockResolvedValue({ stat });
  await show();
  await show(false);
  rotateSession();
  await show();
  await click();
  expect(probe).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledOnce();
});


it.each(['missing', 'denied', 'directory'])('a newer %s stat defeats a late positive probe', async outcome => {
  let finish!: () => void;
  const probe = vi.spyOn(api, 'fsStat').mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ stat });
  })).mockResolvedValueOnce(outcome === 'missing'
    ? { stat: null, error: 'path_not_found' }
    : { stat: { ...stat, denied: outcome === 'denied', entry_type: outcome === 'directory' ? 'directory' : 'file' } })
    .mockResolvedValue({ stat });
  await show();
  await click();
  await act(async () => finish());
  await click();
  expect(probe).toHaveBeenCalledTimes(2);
  expect(select).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
  await click();
  expect(probe).toHaveBeenCalledTimes(3);
  expect(select).toHaveBeenCalledOnce();
});


it.each(['Access denied: sensitive file', 'permission_denied: Failed to stat file: 无权限'])(
  'honors real Agent denials and releases the row at TTL (%s)', async error => {
    const probe = vi.spyOn(api, 'fsStat').mockResolvedValueOnce({ stat: null, error }).mockResolvedValue({ stat });
    await show();
    await click();
    expect(probe).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    await click();
    expect(select).toHaveBeenCalledOnce();
  },
);


it('does not reopen a collapsed workspace when the selected row finishes checking', async () => {
  const probe = vi.spyOn(api, 'fsStat').mockImplementation(() => new Promise(() => {}));
  await show();
  await click();
  expect(probe).toHaveBeenCalledTimes(2);
  const signal = probe.mock.calls[1][3]!;
  expect(signal.aborted).toBe(false);
  await show(true, false);
  expect(signal.aborted).toBe(true);
  expect(select).not.toHaveBeenCalled();
});

it.each([true, false])('reports fresh background refusals to the preview owner (denied=%s)', async denied => {
  vi.spyOn(api, 'fsStat').mockResolvedValue({ stat: denied ? { ...stat, denied } : null });
  await show();
  expect(reportUnavailable).toHaveBeenCalledExactlyOnceWith('data', path, denied);
});
