import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { markAgentConnected } from '../state/agentReconnect';
import { rotateSession } from '../state/sessionScope';
import { PreviewController } from '../state/preview/controller';
import { CollectionsView } from './CollectionsView';
import { ExplorerView } from './ExplorerView';
import { FileBrowser } from './FileBrowser';

const file = { name: 'item.txt', entry_type: 'file' as const, size: 1, modified: null, denied: false };
const agent = {
  id: 'A', name: 'A', status: 'online', last_seen: 0, rtt_ms: null, inflight: 0,
  resource_revision: 1, pending_resource_update: false, last_config_error: null,
  collections_revision: 1, pending_collections_update: false,
  roots: [{ name: 'data', enabled: true, path_display: '/data', pinned_folders: [] }],
  collections: [{ name: 'notes', items: [{ root: 'data', path: '/item.txt' }] }],
} satisfies api.AgentInfo;

let root: Root;
let host: HTMLDivElement;
let panel: HTMLDivElement;
let body: HTMLDivElement;
const select = vi.fn();
const action = vi.fn();
const ghost = () => document.querySelector('[data-preview-file-drag]');
const side = () => document.querySelector<HTMLElement>('[data-preview-drop-side]')?.dataset.previewDropSide;

beforeEach(() => {
  rotateSession();
  vi.stubGlobal('innerWidth', 1300);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(api, 'fsList').mockResolvedValue({ items: [
    file, { ...file, name: 'private', denied: true }, { ...file, name: 'folder', entry_type: 'directory' },
  ], next_cursor: null });
  vi.spyOn(api, 'fsStat').mockResolvedValue({ stat: { ...file, path: '/item.txt' } });
  select.mockClear();
  action.mockClear();
  host = document.createElement('div');
  panel = document.createElement('div');
  body = document.createElement('div');
  panel.dataset.previewWorkspace = '';
  body.dataset.previewHost = '';
  panel.getBoundingClientRect = () => new DOMRect(300, 100, 900, 400);
  panel.append(body);
  document.body.append(host, panel);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  panel.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(source = 'Files', registrationId = 'first') {
  const props = { agentId: agent.id, roots: agent.roots, onFileSelect: select, onAddToCollection: action };
  await act(async () => root.render(
    source === 'Explorer'
      ? <ExplorerView {...props} active currentDir={{ root: 'data', path: '/' }} onNavigateDir={vi.fn()} />
      : source === 'Collections'
        ? <CollectionsView agent={agent} onFileSelect={select}
            previewTabs={{ ...new PreviewController(new AbortController().signal).get(), visible: true }}
            onOpenInFiles={action} onRefresh={vi.fn()} />
        : <FileBrowser {...props} selectedRoot="data" currentPath="/" registrationId={registrationId}
            onApplyNav={vi.fn()} onSwitchRoot={vi.fn()} />,
  ));
  return [...host.querySelectorAll<HTMLElement>('span, bdi')].find(el => el.textContent === file.name)!;
}

function pointer(target: EventTarget, type: string, x: number, pointerType = 'mouse', button = 0) {
  const event = new MouseEvent(type, { button, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, clientX: x, clientY: 200 });
  Object.defineProperties(event, { pointerType: { value: pointerType }, pointerId: { value: 7 } });
  act(() => { target.dispatchEvent(event); });
}

it.each(['Files', 'Explorer', 'Collections'])('drags a %s filename across an iframe in a single motion', async source => {
  const label = await mount(source);
  body.append(document.createElement('iframe'));
  pointer(label, 'pointerdown', 100);
  pointer(window, 'pointermove', 1050);
  expect(ghost()?.textContent).toBe(file.name);
  expect(side()).toBe('right');
  pointer(window, 'pointerup', 1050);
  act(() => label.click());
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', expect.objectContaining({ name: file.name }),
    { mode: 'drop', side: 'right' });
  expect(ghost()).toBeNull();
});

it('uses release coordinates even when the browser omits every move over an iframe', async () => {
  const label = await mount();
  body.append(document.createElement('iframe'));
  pointer(label, 'pointerdown', 100);
  pointer(window, 'pointerup', 1050);
  act(() => label.click());
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', file, { mode: 'drop', side: 'right' });
  expect(ghost()).toBeNull();
});

it('uses the actual divider and release coordinate, starting only after 4px', async () => {
  const label = await mount();
  const separator = document.createElement('div');
  separator.setAttribute('role', 'separator');
  separator.getBoundingClientRect = () => new DOMRect(898, 100, 4, 400);
  panel.append(separator);
  pointer(label, 'pointerdown', 100);
  pointer(window, 'pointermove', 103);
  expect(ghost()).toBeNull();
  pointer(window, 'pointermove', 104);
  expect(ghost()).not.toBeNull();
  expect(side()).toBeUndefined();
  pointer(window, 'pointermove', 900);
  expect(side()).toBe('right');
  pointer(window, 'pointerup', 899);
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', file, { mode: 'drop', side: 'left' });
});

it('leaves ordinary clicks alone and ignores native drops, right clicks, touch, directories and denied files', async () => {
  const label = await mount();
  for (const name of ['folder', 'private']) {
    pointer(host.querySelector('[title="/data/' + name + '"]')!, 'pointerdown', 100);
    pointer(window, 'pointermove', 940);
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 940);
  }
  pointer(label, 'pointerdown', 100, 'mouse', 2);
  pointer(window, 'pointermove', 940);
  pointer(window, 'pointerup', 940);
  pointer(label, 'pointerdown', 100, 'touch');
  pointer(window, 'pointermove', 940);
  pointer(window, 'pointerup', 940);
  body.dispatchEvent(new Event('drop', { bubbles: true }));
  expect(select).not.toHaveBeenCalled();
  pointer(label, 'pointerdown', 100);
  pointer(window, 'pointerup', 101);
  act(() => label.click());
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', file);
});

it('cancels on Escape, agent registration, session rotation, preview change and stale source', async () => {
  const label = await mount();
  const escape = vi.fn();
  document.addEventListener('keydown', escape, { once: true });
  try {
    for (const cancel of [
      () => label.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })),
      () => markAgentConnected(agent.id),
      rotateSession,
      () => body.append(document.createElement('div')),
      () => mount('Files', 'second'),
    ]) {
      pointer(label, 'pointerdown', 100);
      pointer(window, 'pointermove', 1050);
      expect(ghost()).not.toBeNull();
      await act(async () => { await cancel(); });
      expect(ghost()).toBeNull();
      pointer(window, 'pointerup', 1050);
    }
    expect(select).not.toHaveBeenCalled();
    expect(escape).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('keydown', escape);
  }
});


it.each([
  ['Files', 'Add to collection'],
  ['Explorer', 'Add to collection'],
  ['Collections', 'Open in Files'],
])('accepts a drag from a %s hover icon without swallowing ordinary button clicks', async (source, title) => {
  const label = await mount(source);
  pointer(label, 'pointerover', 100);
  const button = host.querySelector<HTMLButtonElement>('button[title="' + title + '"]')!;
  const icon = button.querySelector('svg path')!;
  button.setPointerCapture = vi.fn();
  pointer(icon, 'pointerdown', 100);
  expect(button.setPointerCapture).toHaveBeenCalledWith(7);
  pointer(window, 'pointermove', 1050);
  expect(side()).toBe('right');
  pointer(window, 'pointerup', 1050);
  act(() => button.click());
  expect(action).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', expect.objectContaining({ name: file.name }),
    { mode: 'drop', side: 'right' });

  pointer(icon, 'pointerdown', 100);
  pointer(window, 'pointerup', 101);
  act(() => button.click());
  expect(action).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledTimes(1);
});

it('recovers the file drag handles when a reader unmounts before pointerenter', async () => {
  const label = await mount();
  const handle = () => host.querySelector<HTMLButtonElement>('button[title="Add to collection"]');
  expect(handle()).toBeNull();
  const move = new MouseEvent('pointermove', { bubbles: true, buttons: 0, clientX: 100, clientY: 200 });
  Object.defineProperty(move, 'pointerType', { value: 'mouse' });
  act(() => { label.dispatchEvent(move); });
  expect(handle()).not.toBeNull();
  pointer(handle()!, 'pointerdown', 100);
  pointer(window, 'pointerup', 1050);
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', file, { mode: 'drop', side: 'right' });
});

it('starts before the Files menu button stops bubbling, even without a move event', async () => {
  const label = await mount();
  pointer(label, 'pointerover', 100);
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for item.txt"]')!;
  pointer(button, 'pointerdown', 100);
  pointer(window, 'pointerup', 400);
  act(() => button.click());
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(select).toHaveBeenCalledExactlyOnceWith('data', '/item.txt', file, { mode: 'drop', side: 'left' });
  pointer(button, 'pointerdown', 100);
  pointer(window, 'pointerup', 100);
  act(() => button.click());
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
});

it.each([
  ['Collections', 'Remove from collection'],
  ['Explorer', 'Download file'],
])('never invokes %s action "%s" on a cancelled or successful drag', async (source, title) => {
  const patch = vi.spyOn(api, 'patchCollection').mockImplementation(() => new Promise(() => {}));
  const download = vi.spyOn(api, 'fileRawAccessUrl').mockImplementation(() => new Promise(() => {}));
  const label = await mount(source);
  pointer(label, 'pointerover', 100);
  const button = host.querySelector<HTMLButtonElement>('button[title="' + title + '"]')!;
  for (const escape of [true, false]) {
    pointer(button, 'pointerdown', 100);
    pointer(window, 'pointermove', 950);
    if (escape) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    pointer(window, 'pointerup', 950);
    act(() => button.click());
    expect(patch).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(escape ? 0 : 1);
  }
});
