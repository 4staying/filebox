import { useEffect, useRef } from 'react';

const BACK_GUARD_KEY = '__fileboxBackGuard';

/**
 * Intercepts Android hardware / edge-swipe Back navigation while any mobile
 * overlay or full-screen preview is open, closing the topmost layer instead of
 * exiting the PWA. Uses a single history sentinel and pops it cleanly when all
 * layers are dismissed via UI controls so browser history is never polluted.
 */
export function useMobileBackHandler(
  enabled: boolean,
  layerCount: number,
  onBack: () => void,
) {
  const active = enabled && layerCount > 0;
  const activeRef = useRef(active);
  const onBackRef = useRef(onBack);

  const sentinelPushedRef = useRef(false);
  const pendingProgrammaticPopRef = useRef(0);

  useEffect(() => {
    activeRef.current = active;
    onBackRef.current = onBack;
  }, [active, onBack]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const pushSentinel = () => {
      if (sentinelPushedRef.current) return;
      try {
        const current =
          window.history.state && typeof window.history.state === 'object'
            ? window.history.state
            : {};
        window.history.pushState({ ...current, [BACK_GUARD_KEY]: true }, '');
        sentinelPushedRef.current = true;
      } catch {
        // Ignore in restricted history contexts.
      }
    };

    const handlePopState = () => {
      if (pendingProgrammaticPopRef.current > 0) {
        pendingProgrammaticPopRef.current -= 1;
        if (activeRef.current && !sentinelPushedRef.current) {
          pushSentinel();
        }
        return;
      }
      if (!sentinelPushedRef.current) return;
      sentinelPushedRef.current = false;
      if (activeRef.current) {
        onBackRef.current();
        // A local popup can consume Back without changing the App layer count.
        // Give React a chance to close the last layer before rearming.
        queueMicrotask(() => {
          if (activeRef.current && !sentinelPushedRef.current) pushSentinel();
        });
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (active) {
      if (!sentinelPushedRef.current && pendingProgrammaticPopRef.current === 0) {
        try {
          const current =
            window.history.state && typeof window.history.state === 'object'
              ? window.history.state
              : {};
          window.history.pushState({ ...current, [BACK_GUARD_KEY]: true }, '');
          sentinelPushedRef.current = true;
        } catch {
          // Ignore in restricted history contexts.
        }
      }
      return;
    }
    if (sentinelPushedRef.current) {
      sentinelPushedRef.current = false;
      if (window.history.state?.[BACK_GUARD_KEY]) {
        pendingProgrammaticPopRef.current += 1;
        try {
          window.history.back();
        } catch {
          pendingProgrammaticPopRef.current = Math.max(0, pendingProgrammaticPopRef.current - 1);
        }
      }
    }
  }, [active, layerCount]);
}
