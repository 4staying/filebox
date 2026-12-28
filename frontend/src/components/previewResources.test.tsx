import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { ReadingScope, ReadingStore } from '../state/preview/reading';
import { ResourceStore, type ResourceSnapshot } from '../state/preview/resources';
import { HtmlPreview } from './HtmlPreview';
import { PreviewResourceProvider } from './previewResources';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let store: ResourceStore;
let cached: ResourceSnapshot;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  root = createRoot(host);
  store = new ResourceStore();
  cached = { ...store.get('a'), status: 'ready', version: 1, text: 'cached' };
  vi.spyOn(store, 'get');
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function show(status: ResourceSnapshot['status'], id = 'a', error: string | null = null) {
  vi.mocked(store.get).mockReturnValue({ ...cached, status, error });
  act(() => root.render(
    <PreviewResourceProvider store={store} tab={{ id, resourceKey: 'file' }}>
      <article>cached</article>
    </PreviewResourceProvider>,
  ));
}

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

const notice = () => host.querySelector('[role="status"]');

it('keeps quick checks silent and restarts the delay for another reader', () => {
  show('checking');
  const article = host.querySelector('article');
  advance(150);
  show('checking', 'b');
  advance(150);
  expect(notice()).toBeNull();
  show('ready', 'b');
  advance(500);
  expect(notice()).toBeNull();
  expect(host.querySelector('article')).toBe(article);
});

it('shows a slow check once and preserves Cancel across progress transitions', () => {
  const cancel = vi.spyOn(store, 'cancel');
  show('checking');
  advance(199);
  expect(notice()).toBeNull();
  advance(1);
  expect(notice()?.textContent).toContain('Checking for changes');
  const button = host.querySelector('button');
  show('loading');
  expect(notice()?.textContent).toContain('Refreshing');
  show('checking');
  expect(host.querySelector('button')).toBe(button);
  button!.click();
  expect(cancel).toHaveBeenCalledWith('file', 'a');
});

it('immediately shows transfers, file changes, size confirmation and offline errors', () => {
  show('checking');
  show('loading');
  expect(notice()?.textContent).toContain('Refreshing');
  show('ready');
  show('checking');
  show('changed');
  expect(notice()?.textContent).toContain('Reload');
  show('checking');
  show('confirm');
  expect(notice()?.textContent).toContain('Load anyway');
  show('checking');
  show('error', 'a', 'The agent is offline.');
  expect(notice()?.textContent).toContain('The agent is offline.');
  advance(10000);
  expect(notice()?.textContent).toContain('Retry');
});

it.each(['report.html', 'analysis.ipynb'])('clears rebuild and expiry hints independently for %s', async path => {
  document.body.appendChild(host);
  const reading = new ReadingStore();
  const sessions = vi.spyOn(api, 'createPreviewSession').mockResolvedValue({
    base_url: '/preview/', document_url: '/preview/document', expires_in_sec: 10,
  });
  vi.spyOn(store, 'active').mockReturnValue(true);
  async function showVersion(version: number) {
    vi.mocked(store.get).mockReturnValue({ ...cached, version, size: 16 });
    await act(async () => root.render(
      <ReadingScope store={reading} id="tab">
        <PreviewResourceProvider store={store} tab={{ id: 'tab', resourceKey: path }}>
          <HtmlPreview agentId="a" root="data" path={path} />
        </PreviewResourceProvider>
      </ReadingScope>,
    ));
  }
  const frame = () => host.querySelector('iframe')!;
  const load = () => act(() => {
    window.dispatchEvent(new MessageEvent('message', {
      source: frame().contentWindow, origin: 'null', data: 'filebox-preview-document',
    }));
    frame().dispatchEvent(new Event('load'));
  });
  const reload = () => host.querySelector<HTMLButtonElement>('[aria-label="Reload preview"]')!;
  const open = () => host.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!;

  await showVersion(1);
  load();
  expect(notice()).toBeNull();
  await showVersion(2);
  advance(5000);
  expect(notice()).toBeNull();
  load();
  expect(notice()?.textContent).toContain('Preview rebuilt');
  const original = frame();
  advance(2000);
  await showVersion(2);
  advance(1999);
  expect(notice()?.textContent).toContain('Preview rebuilt');
  advance(1);
  expect(notice()).toBeNull();
  await showVersion(2);
  expect(notice()).toBeNull();
  advance(1000);
  expect(notice()?.textContent).toContain('Preview expired');
  advance(4000);
  expect(notice()).toBeNull();
  expect(frame()).toBe(original);
  expect(open().disabled).toBe(true);
  expect(reload().title).toContain('expired');
  expect(sessions).toHaveBeenCalledTimes(2);
  await act(async () => reload().click());
  load();
  expect(sessions).toHaveBeenCalledTimes(3);
  expect(open().disabled).toBe(false);
  expect(notice()).toBeNull();
});
