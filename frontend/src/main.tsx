import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { bindStaleChunkReload } from './state/appUpdate'

// Some Android browsers keep their bottom controls permanently over the
// layout viewport. `visualViewport.height` is the portion that is actually
// visible above those controls, including when they never collapse.
// Ignore `visualViewport.height` while pinch-zoomed (`scale > 1.01`) so
// zooming in on Android never collapses the app shell height.
function syncViewportHeight() {
  const viewport = window.visualViewport;
  const zoomed = viewport ? viewport.scale > 1.01 : false;
  const height = !zoomed && viewport ? viewport.height : window.innerHeight;
  document.documentElement.style.setProperty(
    '--filebox-viewport-height',
    `${height}px`,
  );
}

syncViewportHeight();
window.addEventListener('resize', syncViewportHeight);
window.addEventListener('orientationchange', () => window.requestAnimationFrame(syncViewportHeight));
window.visualViewport?.addEventListener('resize', syncViewportHeight);
window.visualViewport?.addEventListener('scroll', syncViewportHeight);

// Recover automatically once if a lazy chunk 404s after a Hub upgrade.
bindStaleChunkReload();

// Register the minimal offline-fallback Service Worker so browsers that
// require a SW for native install prompts (e.g. Android Chrome
// `beforeinstallprompt`) recognize filebox as a full installable PWA.
// The SW only intercepts top-level `/` navigations on offline failure and
// never caches /api/*, /ws/*, /_fwd/*, or application bundles.
const SW_UPDATE_MIN_INTERVAL_MS = 30 * 60 * 1000;

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((registration) => {
        let lastChecked = Date.now();
        const checkUpdate = () => {
          if (document.visibilityState !== 'visible') return;
          const now = Date.now();
          if (now - lastChecked < SW_UPDATE_MIN_INTERVAL_MS) return;
          lastChecked = now;
          registration.update().catch(() => {});
        };
        document.addEventListener('visibilitychange', checkUpdate);
        window.addEventListener('online', checkUpdate);
      })
      .catch(() => {
        // Non-fatal: manual browser menu installation still works.
      });
  }, { once: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
