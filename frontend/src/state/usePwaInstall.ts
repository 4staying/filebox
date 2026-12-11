import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
let bound = false;

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function bindPwaInstallListeners() {
  if (bound || typeof window === 'undefined') return;
  bound = true;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });
}

// Start listening at module load so an early `beforeinstallprompt` fired before
// login or App mount is never missed.
bindPwaInstallListeners();

/** Test-only reset helper. */
export function _resetPwaInstallForTest() {
  deferredPrompt = null;
  notify();
}

export function usePwaInstall() {
  const [canInstall, setCanInstall] = useState(() => deferredPrompt !== null);

  useEffect(() => {
    bindPwaInstallListeners();
    const sync = () => setCanInstall(deferredPrompt !== null);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    const promptEvent = deferredPrompt;
    if (!promptEvent) return false;
    deferredPrompt = null;
    notify();
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      return choice.outcome === 'accepted';
    } catch {
      return false;
    }
  }, []);

  return { canInstall, promptInstall };
}
