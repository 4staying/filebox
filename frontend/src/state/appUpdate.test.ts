// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bindStaleChunkReload,
  detectVersionMismatch,
  getBuildVersion,
  reloadForUpdate,
} from './appUpdate';

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('appUpdate', () => {
  it('exposes the build version from package.json and detects stale cached bundles immediately', () => {
    const buildVersion = getBuildVersion();
    expect(buildVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(detectVersionMismatch(buildVersion, buildVersion, null)).toBeNull();
    expect(detectVersionMismatch('9.9.9', buildVersion, null)).toBe('9.9.9');
    expect(detectVersionMismatch('9.9.9', buildVersion, '9.9.9')).toBeNull();
  });

  it('revalidates root HTML and SW registration before reloading, and does not hang on slow networks', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const getRegistration = vi.fn().mockResolvedValue({ update });
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
    const reload = vi.fn();

    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration },
    });

    await reloadForUpdate(reload);
    expect(update).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith('/', {
      cache: 'reload',
      credentials: 'same-origin',
    });
    expect(reload).toHaveBeenCalledOnce();

    // Never hang if fetch/SW stalls on a flaky mobile network.
    vi.useFakeTimers();
    const stalledReload = vi.fn();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const promise = reloadForUpdate(stalledReload);
    await vi.advanceTimersByTimeAsync(1_100);
    await promise;
    expect(stalledReload).toHaveBeenCalledOnce();
  });

  it('auto-reloads once on vite:preloadError when online and guards against reload loops or offline state', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const reload = vi.fn();
    const unbind = bindStaleChunkReload(reload);

    try {
      // Offline: must not reload.
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      const offlineEvt = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(offlineEvt);
      expect(reload).not.toHaveBeenCalled();
      expect(offlineEvt.defaultPrevented).toBe(false);

      // Online: first preload error triggers reload and prevents default throw.
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      const firstEvt = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(firstEvt);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(firstEvt.defaultPrevented).toBe(true);

      // Immediate second preload error inside cooldown is suppressed.
      const secondEvt = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(secondEvt);
      expect(reload).toHaveBeenCalledTimes(1);

      // After 30s cooldown, another real upgrade error can recover again.
      vi.setSystemTime(Date.now() + 31_000);
      const thirdEvt = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(thirdEvt);
      expect(reload).toHaveBeenCalledTimes(2);
    } finally {
      unbind();
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    }
  });
});
