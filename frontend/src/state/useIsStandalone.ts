import { useEffect, useState } from 'react';

const STANDALONE_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: minimal-ui)',
  '(display-mode: fullscreen)',
] as const;

function readStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  const mediaStandalone = STANDALONE_QUERIES.some(
    (query) => window.matchMedia?.(query).matches === true,
  );
  const androidAppReferrer =
    typeof document !== 'undefined' && document.referrer.startsWith('android-app://');
  return iosStandalone || mediaStandalone || androidAppReferrer;
}

export function useIsStandalone(): boolean {
  const [standalone, setStandalone] = useState(readStandalone);

  useEffect(() => {
    const queries = STANDALONE_QUERIES
      .map((query) => window.matchMedia?.(query))
      .filter((mq): mq is MediaQueryList => Boolean(mq));
    if (queries.length === 0) return;
    const onChange = () => setStandalone(readStandalone());
    onChange();
    for (const mq of queries) {
      mq.addEventListener?.('change', onChange);
    }
    return () => {
      for (const mq of queries) {
        mq.removeEventListener?.('change', onChange);
      }
    };
  }, []);

  return standalone;
}
