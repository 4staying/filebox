// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetPwaInstallForTest, usePwaInstall } from './usePwaInstall';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function Harness() {
  const { canInstall, installGuide, canOfferInstall, promptInstall } = usePwaInstall();
  return (
    <div>
      <span data-testid="can-install">{String(canInstall)}</span>
      <span data-testid="install-guide">{String(installGuide)}</span>
      <span data-testid="can-offer">{String(canOfferInstall)}</span>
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

async function withEnv(
  opts: { ua: string; standalone?: boolean; matchMedia?: (query: string) => boolean },
  fn: () => Promise<void>,
) {
  const origUa = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent');
  const origStandalone = Object.getOwnPropertyDescriptor(window.navigator, 'standalone');
  const origMatchMedia = window.matchMedia;
  try {
    Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: opts.ua });
    if (opts.standalone !== undefined) {
      Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: opts.standalone });
    }
    if (opts.matchMedia) {
      window.matchMedia = ((query: string) => ({
        matches: opts.matchMedia!(query),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia;
    }
    await fn();
  } finally {
    if (origUa) Object.defineProperty(window.navigator, 'userAgent', origUa);
    if (origStandalone) {
      Object.defineProperty(window.navigator, 'standalone', origStandalone);
    } else {
      delete (window.navigator as Navigator & { standalone?: boolean }).standalone;
    }
    window.matchMedia = origMatchMedia;
  }
}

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

  it.each([
    [
      'Android Firefox',
      'Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0',
      'android-firefox',
    ],
    [
      'Android OEM / Xiaomi / Chrome fallback',
      'Mozilla/5.0 (Linux; Android 14; 23116PN5BC) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
      'android-browser',
    ],
    [
      'HarmonyOS browser',
      'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile',
      'android-browser',
    ],
    [
      'Android WeChat in-app WebView',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 MicroMessenger/8.0.49 Mobile Safari/537.36',
      'in-app',
    ],
    [
      'Android Feishu in-app WebView',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Lark/7.10.0 Mobile Safari/537.36',
      'in-app',
    ],
    [
      'iOS Safari',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      'ios',
    ],
  ])('selects %s manual guide when native prompt is unavailable', async (_label, ua, expected) => {
    await withEnv({ ua, standalone: false }, async () => {
      await act(async () => root.render(<Harness />));
      expect(host.querySelector('[data-testid="can-install"]')?.textContent).toBe('false');
      expect(host.querySelector('[data-testid="install-guide"]')?.textContent).toBe(expected);
      expect(host.querySelector('[data-testid="can-offer"]')?.textContent).toBe('true');
    });
  });

  it('hides install guides when Android launches in minimal-ui or standalone display mode', async () => {
    await withEnv(
      {
        ua: 'Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0',
        matchMedia: (q) => q === '(display-mode: minimal-ui)',
      },
      async () => {
        await act(async () => root.render(<Harness />));
        expect(host.querySelector('[data-testid="install-guide"]')?.textContent).toBe('null');
        expect(host.querySelector('[data-testid="can-offer"]')?.textContent).toBe('false');
      },
    );
  });
});
