import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import * as api from '../api/client';
import { ExplorerView } from './ExplorerView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function stubCoarsePointer(matches: boolean) {
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })));
}

function pointerEvent(type: string, init: { pointerType: string; clientX?: number; clientY?: number; pointerId?: number }) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerType: { value: init.pointerType },
    clientX: { value: init.clientX ?? 0 },
    clientY: { value: init.clientY ?? 0 },
    pointerId: { value: init.pointerId ?? 1 },
  });
  return ev;
}

describe('ExplorerView touch & contextual row actions', () => {
  let host: HTMLDivElement;
  let root: Root;
  let onFileSelect: Mock<React.ComponentProps<typeof ExplorerView>['onFileSelect']>;
  let onNavigateDir: Mock<React.ComponentProps<typeof ExplorerView>['onNavigateDir']>;
  let onAddToCollection: Mock<NonNullable<React.ComponentProps<typeof ExplorerView>['onAddToCollection']>>;
  let onRootsChange: Mock<NonNullable<React.ComponentProps<typeof ExplorerView>['onRootsChange']>>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    onFileSelect = vi.fn();
    onNavigateDir = vi.fn();
    onAddToCollection = vi.fn();
    onRootsChange = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    vi.spyOn(api, 'fsList').mockResolvedValue({
      items: [
        { name: 'reports', entry_type: 'directory', size: null, modified: '2026-05-01T10:00:00Z', denied: false },
        { name: 'summary.md', entry_type: 'file', size: 1024, modified: '2026-05-02T11:00:00Z', denied: false },
      ],
      next_cursor: null,
    });
    vi.spyOn(api, 'patchRoot').mockResolvedValue({ ok: true, state: 'applied' } as Awaited<ReturnType<typeof api.patchRoot>>);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function mount(opts: { width: number; mapping?: string; coarse: boolean }) {
    vi.stubGlobal('innerWidth', opts.width);
    stubCoarsePointer(opts.coarse);
    await act(async () => {
      root.render(
        <ExplorerView
          agentId="agent-1"
          roots={[{ name: 'demo', enabled: true, path_display: opts.mapping ?? '/srv/demo', pinned_folders: [] }]}
          active
          currentDir={{ root: 'demo', path: '/' }}
          onNavigateDir={onNavigateDir}
          onFileSelect={onFileSelect}
          onAddToCollection={onAddToCollection}
          onRootsChange={onRootsChange}
        />,
      );
    });
  }

  it('dismisses an open row menu when the root is remapped', async () => {
    await mount({ width: 390, coarse: true });
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for summary.md"]')!.click());
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    await mount({ width: 390, coarse: true, mapping: '/different' });
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(onFileSelect).not.toHaveBeenCalled();
  });

  it('replaces cramped mobile inline buttons with a single ⋯ menu button and bottom sheet', async () => {
    await mount({ width: 390, coarse: true });

    // No cramped inline Copy/Download/+ buttons on mobile rows.
    expect(host.querySelector('button[aria-label="Add summary.md to collection"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Download summary.md"]')).toBeNull();

    // Single compact ⋯ menu button per actionable row.
    const fileMore = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for summary.md"]');
    expect(fileMore).not.toBeNull();

    act(() => { fileMore!.click(); });
    expect(onFileSelect).not.toHaveBeenCalled();

    const menu = host.querySelector('[role="menu"][aria-label="Actions for summary.md"]');
    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain('summary.md');
    expect(menu!.textContent).toContain('1.0 KB');
    expect(menu!.textContent).toContain('/srv/demo/summary.md');
    expect(menu!.textContent).toContain('Copy full path');
    expect(menu!.textContent).toContain('Add to collection');
    expect(menu!.textContent).toContain('Download');

    const addBtn = [...menu!.querySelectorAll('button')].find(b => b.textContent?.includes('Add to collection'))!;
    act(() => { addBtn.click(); });
    expect(onAddToCollection).toHaveBeenCalledWith('demo', '/summary.md', null, expect.anything());
  });

  it('supports Pin to sidebar from the Explorer row menu and touch long-press on desktop/hybrid', async () => {
    vi.useFakeTimers();
    await mount({ width: 1200, coarse: false });

    const dirRow = [...host.querySelectorAll('[role="treeitem"]')]
      .find(el => el.textContent?.includes('reports')) as HTMLElement;
    expect(dirRow).toBeDefined();

    // Touch long-press opens the menu and suppresses click activation.
    act(() => {
      dirRow.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'touch', clientX: 60, clientY: 60, pointerId: 7 }));
      vi.advanceTimersByTime(460);
    });
    const menu = host.querySelector('[role="menu"][aria-label="Actions for reports"]');
    expect(menu).not.toBeNull();
    act(() => { dirRow.click(); });
    expect(onNavigateDir).not.toHaveBeenCalled();

    const pinBtn = [...menu!.querySelectorAll('button')].find(b => b.textContent?.includes('Pin to sidebar')) as HTMLButtonElement;
    await act(async () => { pinBtn.click(); });
    expect(api.patchRoot).toHaveBeenCalledWith('agent-1', 'demo', { pin_add: '/reports' });
  });
});
