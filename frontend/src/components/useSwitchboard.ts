import { useEffect, useRef, useState } from 'react';
import * as api from '../api/client';

function message(error: unknown) {
  return (error as api.ApiError)?.message || api.friendlyMessage(error);
}

interface Sample {
  board: api.SwitchboardState;
  time: number;
  rates: Map<number, { up: number; down: number }>;
}

function sample(board: api.SwitchboardState, previous?: Sample): Sample {
  const time = performance.now();
  const rates: Sample['rates'] = new Map();
  if (previous && time - previous.time >= 500) {
    const seconds = (time - previous.time) / 1000;
    const last = new Map(previous.board.outlets.map(item => [item.port, item]));
    for (const outlet of board.outlets) {
      const before = last.get(outlet.port);
      if (before) rates.set(outlet.port, {
        up: Math.max(0, Math.round((outlet.bytes_up - before.bytes_up) / seconds)),
        down: Math.max(0, Math.round((outlet.bytes_down - before.bytes_down) / seconds)),
      });
    }
  }
  return { board, time, rates };
}

// Only poll the open tab. A read that was already in flight when the user
// rewired a port must never replace the mutation response.
export function useSwitchboard(id: string) {
  const [data, setData] = useState<Sample>();
  const [busy, setBusy] = useState<api.SwitchboardAction>();
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const poll = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      if (mutation.current || poll.current) {
        timer = window.setTimeout(refresh, 2000);
        return;
      }
      const controller = new AbortController();
      poll.current = controller;
      void api.getSwitchboard(id, controller.signal).then(board => {
        if (controller.signal.aborted) return;
        setData(previous => sample(board, previous));
        setPollError('');
      }).catch(cause => {
        if (!controller.signal.aborted) setPollError(message(cause));
      }).finally(() => {
        if (poll.current === controller) poll.current = null;
      });
      timer = window.setTimeout(refresh, 2000);
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.clearTimeout(timer);
      poll.current?.abort();
      poll.current = null;
      mutation.current?.abort();
    };
  }, [id]);

  async function change(action: api.SwitchboardAction) {
    if (!data || mutation.current) return false;
    poll.current?.abort();
    poll.current = null;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(action);
    setError('');
    try {
      const board = await api.updateSwitchboard(id, data.board.revision, action, controller.signal);
      if (controller.signal.aborted) return false;
      setData(sample(board));
      setPollError('');
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) setError(message(cause));
      return false;
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setBusy(undefined);
    }
  }

  return { data, busy, error, pollError, setError, change };
}
