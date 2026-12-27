import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import * as api from '../api/client';
import { FileBrowser } from './FileBrowser';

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

describe('FileBrowser touch & contextual row actions', () => {
  let host: HTMLDivElement;
  let root: Root;
  let onFileSelect: Mock<React.ComponentProps<typeof FileBrowser>['onFileSelect']>;
  let onApplyNav: Mock<React.ComponentProps<typeof FileBrowser>['onApplyNav']>;
  let onAddToCollection: Mock<NonNullable<React.ComponentProps<typeof FileBrowser>['onAddToCollection']>>;
  let onRootsChange: Mock<NonNullable<React.ComponentProps<typeof FileBrowser>['onRootsChange']>>;

  const sampleItems: api.FsEntry[] = [
    { name: 'reports', entry_type: 'directory', size: null, modified: '2026-05-01T10:00:00Z', denied: false },
    { name: 'analysis.pdf', entry_type: 'file', size: 2048, modified: '2026-05-02T12:30:00Z', denied: false },
    { name: 'secret.env', entry_type: 'file', size: 128, modified: null, denied: true },
  ];

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    onFileSelect = vi.fn();
    onApplyNav = vi.fn();
    onAddToCollection = vi.fn();
    onRootsChange = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(api, 'fsList').mockResolvedValue({ items: sampleItems, next_cursor: null });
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

  async function mount(opts: { width: number; mapping?: string; coarse?: boolean; pinned?: string[]; currentPath?: string }) {
    vi.stubGlobal('innerWidth', opts.width);
    stubCoarsePointer(opts.coarse ?? false);
    await act(async () => {
      root.render(
        <FileBrowser
          agentId="agent-1"
          roots={[{ name: 'work', enabled: true, path_display: opts.mapping ?? '/srv/work', pinned_folders: opts.pinned ?? [] }]}
          selectedRoot="work"
          currentPath={opts.currentPath ?? '/docs'}
          onApplyNav={onApplyNav}
          onSwitchRoot={vi.fn()}
          onFileSelect={onFileSelect}
          onAddToCollection={onAddToCollection}
          onRootsChange={onRootsChange}
        />,
      );
    });
  }

  it('consumes root menu Escape before the preview shortcut runs', async () => {
    await mount({ width: 1100 });
    const rootButton = host.querySelector<HTMLButtonElement>('button[title="Root: work"]')!;
    act(() => rootButton.click());
    const shortcut = vi.fn();
    document.addEventListener('keydown', shortcut);
    try {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => { rootButton.dispatchEvent(event); });
      expect(rootButton.getAttribute('aria-expanded')).toBe('false');
      expect(event.defaultPrevented).toBe(true);
      expect(shortcut).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', shortcut);
    }
  });

  it('dismisses an open row menu when the root is remapped', async () => {
    await mount({ width: 390, coarse: true });
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for analysis.pdf"]')!.click());
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    await mount({ width: 390, coarse: true, mapping: '/different' });
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(onFileSelect).not.toHaveBeenCalled();
  });

  it('shows a single trailing menu button on mobile and opens file actions without navigating', async () => {
    await mount({ width: 390, coarse: true });

    const fileBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for analysis.pdf"]');
    const dirBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for reports"]');
    const deniedBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for secret.env"]');
    expect(fileBtn).not.toBeNull();
    expect(dirBtn).not.toBeNull();
    expect(deniedBtn).toBeNull();

    act(() => { fileBtn!.click(); });
    expect(onFileSelect).not.toHaveBeenCalled();

    const menu = host.querySelector('[role="menu"][aria-label="Actions for analysis.pdf"]');
    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain('analysis.pdf');
    expect(menu!.textContent).toContain('2.0 KB');
    expect(menu!.textContent).toContain('/srv/work/docs/analysis.pdf');
    expect(menu!.textContent).toContain('Copy full path');
    expect(menu!.textContent).toContain('Add to collection');
    expect(menu!.textContent).toContain('Download');

    const addBtn = [...menu!.querySelectorAll('button')].find(b => b.textContent?.includes('Add to collection'))!;
    act(() => { addBtn.click(); });
    expect(onAddToCollection).toHaveBeenCalledWith('work', '/docs/analysis.pdf', null, expect.anything());
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('dismisses the sheet from the dim backdrop without the tap clicking through', async () => {
    await mount({ width: 390, coarse: true });
    const fileBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for analysis.pdf"]')!;
    act(() => { fileBtn.click(); });
    expect(host.querySelector('[role="menu"]')).not.toBeNull();

    const backdrop = host.querySelector<HTMLDivElement>('[data-testid="row-action-menu-backdrop"]')!;
    expect(backdrop).not.toBeNull();

    // The tap's pointerdown must leave the backdrop mounted. Dismissing here
    // would unmount it before pointerup, so the tap's click could hit the row.
    act(() => {
      backdrop.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'touch', clientX: 20, clientY: 20 }));
    });
    expect(host.querySelector('[role="menu"]')).not.toBeNull();

    act(() => { backdrop.click(); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(onFileSelect).not.toHaveBeenCalled();
  });

  it('copies full path with confirmation feedback and auto-closes', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    await mount({ width: 390, coarse: true });
    const fileBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for analysis.pdf"]')!;
    act(() => { fileBtn.click(); });

    const copyBtn = [...host.querySelectorAll('[role="menu"] button')]
      .find(b => b.textContent?.includes('Copy full path')) as HTMLButtonElement;
    await act(async () => { copyBtn.click(); });

    expect(writeText).toHaveBeenCalledWith('/srv/work/docs/analysis.pdf');
    expect(host.querySelector('[role="menu"]')?.textContent).toContain('Copied full path');

    act(() => { vi.advanceTimersByTime(500); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('allows pinning and unpinning folders from the row action menu and surfaces errors inline', async () => {
    await mount({ width: 390, coarse: true });
    const dirBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for reports"]')!;
    act(() => { dirBtn.click(); });

    const pinBtn = [...host.querySelectorAll('[role="menu"] button')]
      .find(b => b.textContent?.includes('Pin to sidebar')) as HTMLButtonElement;
    expect(pinBtn).toBeDefined();

    await act(async () => { pinBtn.click(); });
    expect(api.patchRoot).toHaveBeenCalledWith('agent-1', 'work', { pin_add: '/docs/reports' });
    expect(onRootsChange).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="menu"]')).toBeNull();

    // Error path stays open and displays inline alert.
    vi.mocked(api.patchRoot).mockRejectedValueOnce({ error: 'backend_offline' });
    act(() => { dirBtn.click(); });
    const retryPin = [...host.querySelectorAll('[role="menu"] button')]
      .find(b => b.textContent?.includes('Pin to sidebar')) as HTMLButtonElement;
    await act(async () => { retryPin.click(); });
    expect(host.querySelector('[role="menu"] [role="alert"]')?.textContent).toContain('Agent is offline');
  });

  it('shows the trailing menu button on wide coarse-pointer tablets (iPad landscape)', async () => {
    await mount({ width: 1024, coarse: true });
    expect(host.querySelector('button[aria-label="Actions for analysis.pdf"]')).not.toBeNull();
  });

  it('keeps desktop fine-pointer rows uncluttered at rest, while supporting long-press and right-click', async () => {
    vi.useFakeTimers();
    await mount({ width: 1200, coarse: false });

    // No trailing ⋯ button on desktop mouse layout.
    expect(host.querySelector('button[aria-label="Actions for analysis.pdf"]')).toBeNull();

    const row = [...host.querySelectorAll('div')].find(
      el => el.getAttribute('style')?.includes('grid-template-columns') && el.textContent?.includes('analysis.pdf'),
    )!;
    expect(row).toBeDefined();

    // Touch pointerover does NOT trigger hover overlay buttons.
    act(() => { row.dispatchEvent(pointerEvent('pointerover', { pointerType: 'touch' })); });
    expect(row.querySelector('button[title="Copy full path"]')).toBeNull();

    // Dragging > 8px cancels touch long-press (protects vertical scrolling).
    act(() => {
      row.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'touch', clientX: 50, clientY: 50, pointerId: 2 }));
      row.dispatchEvent(pointerEvent('pointermove', { pointerType: 'touch', clientX: 50, clientY: 70, pointerId: 2 }));
      vi.advanceTimersByTime(500);
    });
    expect(host.querySelector('[role="menu"]')).toBeNull();

    // Steady touch long-press opens the action menu and suppresses the follow-up click.
    act(() => {
      row.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'touch', clientX: 50, clientY: 50, pointerId: 3 }));
      vi.advanceTimersByTime(460);
    });
    expect(host.querySelector('[role="menu"][aria-label="Actions for analysis.pdf"]')).not.toBeNull();
    act(() => { row.click(); });
    expect(onFileSelect).not.toHaveBeenCalled();

    // Escape dismisses the menu.
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('[role="menu"]')).toBeNull();

    // Desktop right-click also opens the menu.
    act(() => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }));
    });
    expect(host.querySelector('[role="menu"][aria-label="Actions for analysis.pdf"]')).not.toBeNull();
  });

  it('gives desktop mouse hover instant +, Copy, Pin (folders), and ⋯ popover trigger', async () => {
    await mount({ width: 1200, coarse: false });

    const fileRow = [...host.querySelectorAll('div')].find(
      el => el.getAttribute('style')?.includes('grid-template-columns') && el.textContent?.includes('analysis.pdf'),
    )!;
    const dirRow = [...host.querySelectorAll('div')].find(
      el => el.getAttribute('style')?.includes('grid-template-columns') && el.textContent?.includes('reports'),
    )!;

    // Hover file row with mouse → +, Copy, and ⋯ appear.
    act(() => { fileRow.dispatchEvent(pointerEvent('pointerover', { pointerType: 'mouse' })); });
    expect(fileRow.querySelector('button[title="Add to collection"]')).not.toBeNull();
    expect(fileRow.querySelector('button[title="Copy full path"]')).not.toBeNull();
    const moreBtn = fileRow.querySelector<HTMLButtonElement>('button[aria-label="Actions for analysis.pdf"]')!;
    expect(moreBtn).not.toBeNull();

    // Clicking ⋯ opens the popover and keeps the button anchored even after pointer leaves row.
    act(() => { moreBtn.click(); });
    act(() => { fileRow.dispatchEvent(pointerEvent('pointerout', { pointerType: 'mouse' })); });
    const menu = host.querySelector('[role="menu"][aria-label="Actions for analysis.pdf"]');
    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain('Download');
    expect(fileRow.querySelector('button[aria-label="Actions for analysis.pdf"]')).not.toBeNull();

    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

    // Hover folder row with mouse → 1-click Pin button appears and pins directly.
    act(() => { dirRow.dispatchEvent(pointerEvent('pointerover', { pointerType: 'mouse' })); });
    const pinBtn = dirRow.querySelector<HTMLButtonElement>('button[aria-label="Pin reports"]')!;
    expect(pinBtn).not.toBeNull();
    await act(async () => { pinBtn.click(); });
    expect(api.patchRoot).toHaveBeenCalledWith('agent-1', 'work', { pin_add: '/docs/reports' });
    expect(onRootsChange).toHaveBeenCalledTimes(1);
  });

  it('inserts a path separator at root when path_display has no trailing slash', async () => {
    await mount({ width: 390, coarse: true, currentPath: '/' });
    const fileBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for analysis.pdf"]')!;
    act(() => { fileBtn.click(); });
    expect(host.querySelector('[role="menu"]')?.textContent).toContain('/srv/work/analysis.pdf');
    expect(host.querySelector('[role="menu"]')?.textContent).not.toContain('/srv/workanalysis.pdf');

    // Tapping the same ⋯ button again toggles the menu closed.
    act(() => { fileBtn.click(); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });
});
