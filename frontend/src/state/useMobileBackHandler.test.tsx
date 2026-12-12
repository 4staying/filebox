// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMobileBackHandler } from './useMobileBackHandler';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function Harness({ enabled }: { enabled: boolean }) {
  const [layers, setLayers] = useState(0);
  useMobileBackHandler(enabled, layers, () => setLayers((n) => Math.max(0, n - 1)));
  return (
    <div>
      <span data-testid="layers">{layers}</span>
      <button type="button" data-testid="open" onClick={() => setLayers((n) => n + 1)}>
        Open
      </button>
      <button type="button" data-testid="close" onClick={() => setLayers((n) => Math.max(0, n - 1))}>
        Close
      </button>
    </div>
  );
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  window.history.replaceState({}, '', '/');
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('useMobileBackHandler', () => {
  it('closes stacked mobile layers one by one on Android back popstate without pushing duplicates', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    await act(async () => root.render(<Harness enabled />));
    expect(pushSpy).not.toHaveBeenCalled();

    // Open layer 1 (preview) and layer 2 (drawer): only one sentinel should be pushed.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="open"]')!.click();
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="open"]')!.click();
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="layers"]')?.textContent).toBe('2');

    // First system back closes layer 2 and re-arms sentinel for layer 1.
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(host.querySelector('[data-testid="layers"]')?.textContent).toBe('1');
    expect(pushSpy).toHaveBeenCalledTimes(2);

    // Second system back closes layer 1 and leaves history clean (no extra push).
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(host.querySelector('[data-testid="layers"]')?.textContent).toBe('0');
    expect(pushSpy).toHaveBeenCalledTimes(2);
  });

  it('pops the sentinel cleanly when dismissed via UI controls and ignores that popstate', async () => {
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => root.render(<Harness enabled />));

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="open"]')!.click();
    });
    expect(host.querySelector('[data-testid="layers"]')?.textContent).toBe('1');

    // Dismiss via UI button: sentinel is popped via history.back(), without double-closing.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="close"]')!.click();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="layers"]')?.textContent).toBe('0');
  });

  it('does not touch history on desktop (enabled=false)', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    await act(async () => root.render(<Harness enabled={false} />));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="open"]')!.click();
    });
    expect(pushSpy).not.toHaveBeenCalled();
  });
});
