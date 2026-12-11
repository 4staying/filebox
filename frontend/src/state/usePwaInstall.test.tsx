// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetPwaInstallForTest, usePwaInstall } from './usePwaInstall';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function Harness() {
  const { canInstall, promptInstall } = usePwaInstall();
  return (
    <div>
      <span data-testid="can-install">{String(canInstall)}</span>
      <button type="button" onClick={() => void promptInstall()}>Install</button>
    </div>
  );
}

beforeEach(() => {
  _resetPwaInstallForTest();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  _resetPwaInstallForTest();
});

describe('usePwaInstall', () => {
  it('captures beforeinstallprompt, prompts on demand, and clears on install', async () => {
    await act(async () => root.render(<Harness />));
    expect(host.querySelector('[data-testid="can-install"]')?.textContent).toBe('false');

    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
    };
    event.prompt = prompt;
    event.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });

    await act(async () => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(host.querySelector('[data-testid="can-install"]')?.textContent).toBe('true');

    await act(async () => {
      host.querySelector('button')!.click();
    });
    expect(prompt).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-testid="can-install"]')?.textContent).toBe('false');
  });

  it('retains an early beforeinstallprompt fired before mount and clears on appinstalled', async () => {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
    };
    event.prompt = vi.fn().mockResolvedValue(undefined);
    event.userChoice = Promise.resolve({ outcome: 'dismissed', platform: 'web' });
    window.dispatchEvent(event);

    await act(async () => root.render(<Harness />));
    expect(host.querySelector('[data-testid="can-install"]')?.textContent).toBe('true');

    await act(async () => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(host.querySelector('[data-testid="can-install"]')?.textContent).toBe('false');
  });
});
