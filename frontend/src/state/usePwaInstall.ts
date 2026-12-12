import { useCallback, useEffect, useState } from 'react';
import { useIsStandalone } from './useIsStandalone';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallGuideKind = 'ios' | 'in-app' | 'android-firefox' | 'android-browser';

const IN_APP_WEBVIEW_RE =
  /MicroMessenger|Lark|Feishu|DingTalk|QQ\/|Weibo|FBAN|FBAV|Instagram|Line\/|BytedanceWebview/i;

/** Detect iOS / iPadOS browsers where Apple does not fire `beforeinstallprompt`. */
export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ reports "Macintosh" in UA with multi-touch support.
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
}

/** Detect Android / HarmonyOS mobile & tablet browsers. */
export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Android|HarmonyOS|OpenHarmony/i.test(ua);
}

/**
 * Determine which manual install guide fits the current browser when native
 * `beforeinstallprompt` is unavailable (e.g. Firefox Android, Chinese OEM
 * browsers, in-app WebViews like WeChat/Feishu/DingTalk, or iOS Safari).
 */
export function detectInstallGuide(): InstallGuideKind | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  const mobile = isIosDevice() || isAndroidDevice();
  if (!mobile) return null;
  if (IN_APP_WEBVIEW_RE.test(ua)) return 'in-app';
  if (isIosDevice()) return 'ios';
  if (/Firefox\//i.test(ua)) return 'android-firefox';
  return 'android-browser';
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
  const isStandalone = useIsStandalone();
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

  const installGuide = !isStandalone && !canInstall ? detectInstallGuide() : null;
  const canOfferInstall = canInstall || installGuide !== null;

  return { canInstall, installGuide, canOfferInstall, promptInstall };
}
