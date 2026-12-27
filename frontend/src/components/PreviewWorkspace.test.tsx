import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentInfo } from '../api/client';
import { PreviewController } from '../state/preview/controller';
import { selectedTab } from '../state/previewTabs';
import { dismissPreviewPopup } from './previewPopups';
import { PreviewWorkspace } from './PreviewWorkspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Exercise real tab commands and responsive layout without starting a viewer.
vi.mock('./PreviewHost', () => ({ PreviewHost: () => <div id="host" /> }));

const agent: AgentInfo = {
  id: 'A', name: 'A', status: 'online', rtt_ms: null, last_seen: 0, inflight: 0,
  resource_revision: 1, pending_resource_update: false, last_config_error: null,
  collections_revision: 1, pending_collections_update: false, collections: [],
  roots: [{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }],
};
let controller: PreviewController;
let root: Root;
let el: HTMLDivElement;
let containerWidth = 900;
let resize: () => void;
const collect = vi.fn();
const tabSelector = '[role="tab"]';
const find = (query: string) => el.querySelector<HTMLElement>(query)!;
const all = (query: string) => Array.from(el.querySelectorAll<HTMLElement>(query));
const click = (selector: string) => act(() => find(selector).click());
const item = (text: string) => act(() => all('[role^=menuitem]').find(node => node.textContent === text)!.click());
const key = (key: string) => act(() => {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const open = (path: string) => act(() => controller.open({
  agentId: 'A', root: 'data', path,
  entry: { entry_type: 'file', name: path.split('/').at(-1)!, size: null, modified: null, denied: false },
}));
const resizePanel = (width: number) => act(() => { containerWidth = width; resize(); });

function TestPanel() {
  const preview = useSyncExternalStore(controller.subscribe, controller.get);
  return <PreviewWorkspace agent={agent} previewTabs={preview} mobile={false} onAddToCollection={collect} />;
}

beforeEach(() => {
  containerWidth = 900;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => containerWidth);
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resize = cb; }
    observe() {}
    disconnect() {}
  });
  collect.mockClear();
  controller = new PreviewController(new AbortController().signal);
  controller.connect(agent, [agent], false, 'test-scope', false);
  open('/a.md');
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  act(() => root.render(<TestPanel />));
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it('keeps a compact single-file header, targets each pane independently, and preserves the split through narrowing', () => {
  const host = find('#host');
  expect(find(tabSelector)).toBeNull();
  click('[title="Tab actions"]');
  item('Copy to other pane');
  expect(all('[data-preview-header]')).toHaveLength(2);
  open('/b.md');
  click('[data-preview-header="left"] [title="Add to collection"]');
  expect(collect).toHaveBeenCalledWith('data', '/a.md', expect.any(HTMLElement));
  click('[data-preview-header="right"] [title="Add to collection"]');
  expect(collect).toHaveBeenCalledWith('data', '/b.md', expect.any(HTMLElement));
  const splitter = find('[role="separator"]');
  act(() => splitter.focus());
  key('ArrowRight');
  expect(controller.get().ratio).toBeCloseTo(.55);
  resizePanel(390);
  expect(all('[data-preview-header]')).toHaveLength(1);
  click('[title="Jump to open preview"]');
  expect(all('[role=option]')).toHaveLength(3);
  act(() => all('[role=option]')[0].click());
  expect(find('[data-preview-header]').dataset.previewHeader).toBe('left');
  resizePanel(900);
  expect(controller.get().ratio).toBeCloseTo(.55);
  expect(all('[data-preview-header]')).toHaveLength(2);
  expect(find('#host')).toBe(host);
});

it('distinguishes parents, roves focus without activation, filters paths and consumes Back and Escape once', () => {
  open('/dir1/log/output.csv');
  open('/dir2/log/output.csv');
  const tabs = all(tabSelector);
  expect(tabs.map(tab => tab.textContent)).toEqual(['a.md', 'output.csvdir1/log', 'output.csvdir2/log']);
  act(() => tabs[2].focus());
  key('Home');
  expect(document.activeElement).toBe(tabs[0]);
  key('ArrowRight');
  expect(document.activeElement).toBe(tabs[1]);
  expect(selectedTab(controller.get())?.path).toBe('/dir2/log/output.csv');
  click('[title="Jump to open preview"]');
  const input = find('[role="combobox"]');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'data/DIR1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(all('[role=option]')).toHaveLength(1);
  key('Enter');
  expect(selectedTab(controller.get())?.path).toBe('/dir1/log/output.csv');
  click('[title="Tab actions"]');
  key('Escape');
  expect(find('[role=menu]')).toBeNull();
  click('[title="Jump to open preview"]');
  act(() => { expect(dismissPreviewPopup()).toBe(true); });
  expect(dismissPreviewPopup()).toBe(false);
  expect(all(tabSelector)).toHaveLength(3);
});

it('keeps a temporary tab, handles middle close, re-open and stale menu targets', () => {
  click('[title="Tab actions"]');
  item('Preview options');
  item('Temporary previews');
  open('/b.md');
  const id = selectedTab(controller.get())!.id;
  expect(selectedTab(controller.get())!.temporary).toBe(true);
  click('[title="Tab actions"]');
  item('Keep open');
  expect(selectedTab(controller.get())!.temporary).toBe(false);
  click('[title="Tab actions"]');
  item('Close other tabs');
  expect(selectedTab(controller.get())!.id).toBe(id);
  open('/next.md');
  act(() => all(tabSelector)[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
  expect(find('[role=menu]')).toBeTruthy();
  act(() => controller.get().move(id, 'left', 1));
  expect(find('[role=menu]')).toBeNull();
  act(() => all(tabSelector)[1].dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true })));
  expect(selectedTab(controller.get())?.path).toBe('/next.md');
  click('[title="Tab actions"]');
  item('Reopen closed tab');
  expect(selectedTab(controller.get())?.path).toBe('/b.md');
  expect(selectedTab(controller.get())?.id).not.toBe(id);
  click('[title="Tab actions"]');
  item('Close all tabs');
  expect(controller.get().panes).toHaveLength(0);
  expect(controller.get().canReopen).toBe(true);
});
