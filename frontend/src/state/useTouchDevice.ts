import { useEffect, useState } from 'react';

const COARSE_POINTER_QUERY = '(hover: none), (pointer: coarse)';

function queryCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(COARSE_POINTER_QUERY).matches;
}

/**
 * True when the primary input lacks hover or uses a coarse pointer (phones,
 * tablets, iPads, touch-only displays). Unlike `useIsMobile`, this remains
 * true on wide tablets in landscape so hover-only actions stay reachable.
 */
export function useIsCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(queryCoarsePointer);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(COARSE_POINTER_QUERY);
    const update = () => setCoarse(mql.matches);
    update();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => mql.removeEventListener('change', update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);

  return coarse;
}
