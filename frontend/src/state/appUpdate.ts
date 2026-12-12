const PRELOAD_RELOAD_KEY = 'filebox.lastPreloadReloadAt';
const PRELOAD_RELOAD_COOLDOWN_MS = 30_000;
const RELOAD_PREP_TIMEOUT_MS = 1_000;

/**
 * Resolve the running frontend bundle version injected at build time from
 * `frontend/package.json` (kept in lockstep with `crates/hub/Cargo.toml`).
 */
export function getBuildVersion(): string | null {
  const v = (import.meta.env.VITE_APP_VERSION as string | undefined)?.trim();
  return v ? v : null;
}

/**
 * Determine whether the running Hub version is newer/different from the
 * running frontend bundle (catching both mid-session Hub upgrades and stale
 * cached bundles loaded on PWA startup).
 */
export function detectVersionMismatch(
  hubVersion: string | null | undefined,
  baselineVersion: string | null,
  dismissedVersion: string | null,
): string | null {
  if (!hubVersion || !baselineVersion) return null;
  if (hubVersion === baselineVersion || hubVersion === dismissedVersion) return null;
  return hubVersion;
}

/**
 * Trigger a cache-revalidating reload for PWA / mobile browsers:
 * 1. Best-effort check for a newer Service Worker registration.
 * 2. Best-effort `cache: 'reload'` fetch of `/` so stubborn mobile HTTP caches
 *    refresh `index.html` before the navigation reload.
 * 3. Always reloads within `RELOAD_PREP_TIMEOUT_MS` even on slow/flaky links.
 */
export async function reloadForUpdate(
  reload: () => void = () => window.location.reload(),
): Promise<void> {
  const prep: Promise<unknown>[] = [];

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    prep.push(
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => reg?.update())
        .catch(() => {}),
    );
  }

  if (typeof fetch === 'function') {
    prep.push(
      fetch('/', { cache: 'reload', credentials: 'same-origin' }).catch(() => {}),
    );
  }

  if (prep.length > 0) {
    await Promise.race([
      Promise.allSettled(prep),
      new Promise<void>((resolve) => setTimeout(resolve, RELOAD_PREP_TIMEOUT_MS)),
    ]);
  }

  reload();
}

/**
 * Recover once from stale Vite lazy-chunk 404s (`vite:preloadError`) after a
 * Hub upgrade removes old hashed chunks, guarded against offline reload loops.
 */
export function bindStaleChunkReload(
  reload: () => void = () => void reloadForUpdate(),
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const now = Date.now();
      const prev = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY) || '0');
      if (Number.isFinite(prev) && now - prev < PRELOAD_RELOAD_COOLDOWN_MS) {
        return;
      }
      sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
    } catch {
      // If sessionStorage is unavailable, avoid risking an unbounded reload loop.
      return;
    }
    event.preventDefault();
    reload();
  };
  window.addEventListener('vite:preloadError', handler);
  return () => window.removeEventListener('vite:preloadError', handler);
}
