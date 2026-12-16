import { useLayoutEffect, useRef, useState } from 'react';

// For a single replaceable user intent. Each signal is a unique generation,
// even across A → B → A. Check it after awaits even if the API supports abort.
export function useLatestRequest() {
  const active = useRef<AbortController | null>(null);
  const [requests] = useState(() => {
    function cancel() {
      const previous = active.current;
      active.current = null;
      previous?.abort();
    }
    function begin() {
      cancel();
      active.current = new AbortController();
      return active.current.signal;
    }
    function finish(signal: AbortSignal) {
      if (active.current?.signal === signal) active.current = null;
    }
    return { begin, cancel, finish };
  });
  useLayoutEffect(() => requests.cancel, [requests]);
  return requests;
}
