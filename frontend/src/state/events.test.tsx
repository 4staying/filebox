import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventsAccessUrl } from '../api/client';
import type { SseEvent } from './events';

vi.mock('../api/client', () => ({ eventsAccessUrl: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeEventSource {
  static CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  url: string;
  close = vi.fn();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { type: string; data: string }) => void) | null = null;
  handlers = new Map<string, (event: { data: string }) => void>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, callback: (event: { data: string }) => void) {
    this.handlers.set(name, callback);
  }
  emit(name: string, data: string) {
    if (name === 'message') this.onmessage?.({ type: name, data });
    else this.handlers.get(name)?.({ data });
  }
}

let root: Root | null;
let host: HTMLDivElement;
let useSse: typeof import('./events')['useSse'];
let isAgentOnline: typeof import('./agentReconnect')['isAgentOnline'];
let syncAgentOnlineStatus: typeof import('./agentReconnect')['syncAgentOnlineStatus'];
type Listener = (event: SseEvent) => void;
const latest = () => FakeEventSource.instances.at(-1)!;

function Harness({ listener, enabled }: { listener: Listener; enabled: boolean }) {
  useSse(listener, enabled);
  return null;
}

function render(listeners: Listener[], enabled = true) {
  if (!root) {
    host = document.createElement('div');
    root = createRoot(host);
  }
  act(() => {
    root!.render(<>{listeners.map((listener, index) =>
      <Harness key={index} listener={listener} enabled={enabled} />,
    )}</>);
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-01T00:00:00Z'));
  vi.resetAllMocks();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.instances = [];
  root = null;
  ({ useSse } = await import('./events'));
  ({ isAgentOnline, syncAgentOnlineStatus } = await import('./agentReconnect'));
  syncAgentOnlineStatus([]);
  vi.mocked(eventsAccessUrl).mockResolvedValue({
    url: '/api/events?access_token=bearer', expiresInSec: 1800,
  });
});
afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  syncAgentOnlineStatus([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useSse shared connection lifecycle', () => {
  it('shares one pending mint/source and closes only after the last subscriber leaves', async () => {
    const mint = deferred<{ url: string; expiresInSec: number }>();
    vi.mocked(eventsAccessUrl).mockReturnValueOnce(mint.promise);
    const first = vi.fn();
    const second = vi.fn();
    render([first, second]);
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(0);
    await act(async () => {
      mint.resolve({ url: '/events?token=shared', expiresInSec: 1800 });
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    const source = latest();
    expect(source.url).toBe('/events?token=shared');
    source.emit('progress', '{"bytes":12}');
    expect(first).toHaveBeenCalledWith({ event: 'progress', data: { bytes: 12 } });
    expect(second).toHaveBeenCalledWith({ event: 'progress', data: { bytes: 12 } });
    render([first]);
    expect(source.close).not.toHaveBeenCalled();
    source.emit('progress', '{"bytes":13}');
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(1);
    render([]);
    expect(source.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(3600000); });
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
  });

  it('does not connect when disabled and disconnects when disabled later', async () => {
    const listener = vi.fn();
    render([listener], false);
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(eventsAccessUrl).not.toHaveBeenCalled();
    render([listener]);
    await act(async () => {});
    const source = latest();
    render([listener], false);
    expect(source.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the latest callback without reconnecting or resubscribing', async () => {
    const oldListener = vi.fn();
    const newListener = vi.fn();
    render([oldListener]);
    await act(async () => {});
    const source = latest();
    render([newListener]);
    source.emit('collections_updated', '{"revision":2}');
    expect(oldListener).not.toHaveBeenCalled();
    expect(newListener).toHaveBeenCalledExactlyOnceWith({
      event: 'collections_updated', data: { revision: 2 },
    });
    expect(source.close).not.toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'failure'])('ignores a late mint %s after unsubscribe', async outcome => {
    const mint = deferred<{ url: string; expiresInSec: number }>();
    vi.mocked(eventsAccessUrl).mockReturnValueOnce(mint.promise);
    render([vi.fn()]);
    render([]);
    await act(async () => {
      if (outcome === 'failure') mint.reject(new Error('offline'));
      else mint.resolve({ url: '/late', expiresInSec: 1800 });
    });
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
  });
});

describe('SSE retry and token refresh through useSse', () => {
  it('grows reconnect backoff to the cap with deterministic jitter, reusing then reminting', async () => {
    vi.mocked(Math.random).mockReturnValue(0.5);
    render([vi.fn()]);
    await act(async () => {});
    for (const delay of [1250, 2500, 5000, 10000, 20000, 37500, 37500]) {
      const source = latest();
      const count = FakeEventSource.instances.length;
      act(() => { source.onerror?.(); });
      expect(source.close).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(delay - 1); });
      expect(FakeEventSource.instances).toHaveLength(count);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(FakeEventSource.instances).toHaveLength(count + 1);
      if (count <= 2) expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
    }
    expect(eventsAccessUrl).toHaveBeenCalledTimes(6);
    act(() => { latest().onopen?.(); latest().onerror?.(); });
    const count = FakeEventSource.instances.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(1249); });
    expect(FakeEventSource.instances).toHaveLength(count);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(FakeEventSource.instances).toHaveLength(count + 1);
  });

  it('backs off on mint failure and stops retrying after unmount', async () => {
    vi.mocked(eventsAccessUrl).mockRejectedValue(new Error('offline'));
    render([vi.fn()]);
    await act(async () => {});
    expect(FakeEventSource.instances).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(eventsAccessUrl).toHaveBeenCalledTimes(2);
    act(() => { root!.unmount(); root = null; });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(eventsAccessUrl).toHaveBeenCalledTimes(2);
  });

  it.each([
    [120, 60000], [60, 5000], [1, 5000],
  ])('refreshes a %is token after %ims with a five-second floor', async (ttl, delay) => {
    vi.mocked(eventsAccessUrl).mockResolvedValueOnce({ url: '/old', expiresInSec: ttl })
      .mockResolvedValueOnce({ url: '/new', expiresInSec: 1800 });
    render([vi.fn()]);
    await act(async () => {});
    const old = latest();
    await act(async () => { await vi.advanceTimersByTimeAsync(delay - 1); });
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);
    expect(old.close).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(old.close).toHaveBeenCalledTimes(1);
    expect(eventsAccessUrl).toHaveBeenCalledTimes(2);
    expect(latest().url).toBe('/new');
  });
});

describe('SSE dispatch', () => {
  it.each([
    'agent_connected', 'agent_disconnected', 'resources_updated',
    'collections_updated', 'forwards_updated', 'temp_updated', 'progress', 'sync_required',
    'message',
  ])('dispatches parsed %s events and ignores malformed JSON', async event => {
    const listener = vi.fn();
    render([listener]);
    await act(async () => {});
    expect(() => latest().emit(event, 'not JSON')).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
    latest().emit(event, '{"agent_id":"a","revision":2}');
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      event, data: { agent_id: 'a', revision: 2 },
    });
  });

  it('updates the online registry before notifying subscribers', async () => {
    const observations: boolean[] = [];
    render([() => { observations.push(isAgentOnline('a')); }]);
    await act(async () => {});
    expect(isAgentOnline('a')).toBe(false);
    latest().emit('agent_connected', '{"agent_id":"a"}');
    expect(isAgentOnline('a')).toBe(true);
    latest().emit('agent_disconnected', '{"agent_id":"a"}');
    expect(isAgentOnline('a')).toBe(false);
    expect(observations).toEqual([true, false]);
  });

  it('reopens stale SSE after long background sleep and on online recovery, reminting expired tokens', async () => {
    vi.mocked(eventsAccessUrl)
      .mockResolvedValueOnce({ url: '/events?token=first', expiresInSec: 1800 })
      .mockResolvedValueOnce({ url: '/events?token=second', expiresInSec: 1800 });
    render([vi.fn()]);
    await act(async () => {});
    const first = latest();

    // Brief 5s background switch should keep the live EventSource untouched.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(Date.now() + 5_000);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {});
    expect(first.close).not.toHaveBeenCalled();

    // Long 60s background sleep forces a fresh socket (reusing still-valid token).
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {});
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(eventsAccessUrl).toHaveBeenCalledTimes(1);

    // Network `online` event after token expiry remints and reconnects.
    const second = latest();
    vi.setSystemTime(Date.now() + 1_800_000);
    window.dispatchEvent(new Event('online'));
    await act(async () => {});
    expect(second.close).toHaveBeenCalledTimes(1);
    expect(eventsAccessUrl).toHaveBeenCalledTimes(2);
    expect(latest().url).toBe('/events?token=second');
  });
});

it.each(['offline', 'wake', 'token'])('requests one reconciliation per reopened stream after %s', async reason => {
  const listener = vi.fn();
  render([listener]);
  await act(async () => {});
  const old = latest();
  old.onopen?.();
  expect(listener).toHaveBeenCalledExactlyOnceWith({ event: 'sync_required', data: {} });
  listener.mockClear();
  await act(async () => {
    if (reason === 'wake') window.dispatchEvent(new Event('online'));
    if (reason === 'offline') old.onerror?.();
    await vi.advanceTimersByTimeAsync(reason === 'token' ? 1740000 : 1000);
  });
  expect(latest()).not.toBe(old);
  old.onopen?.();
  old.emit('temp_updated', '{"agent_id":"a"}');
  old.onerror?.();
  expect(listener).not.toHaveBeenCalled();
  latest().onopen?.();
  latest().onopen?.();
  expect(listener).toHaveBeenCalledExactlyOnceWith({ event: 'sync_required', data: {} });
  render([]);
  render([listener]);
  await act(async () => {});
  latest().onopen?.();
  expect(listener).toHaveBeenCalledTimes(2);
});

it('ignores a superseded mint even if it resolves after a fresh login', async () => {
  const previous = deferred<{ url: string; expiresInSec: number }>();
  vi.mocked(eventsAccessUrl).mockReturnValueOnce(previous.promise);
  render([vi.fn()]);
  render([]);
  render([vi.fn()]);
  await act(async () => {});
  await act(async () => { previous.resolve({ url: '/obsolete', expiresInSec: 1800 }); });
  await act(async () => {
    latest().onerror?.();
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(latest().url).toBe('/api/events?access_token=bearer');
});


it('reconciles a sequence gap on a still-open stream', async () => {
  const listener = vi.fn();
  render([listener]);
  await act(async () => {});
  const source = latest();
  source.onopen?.();
  listener.mockClear();
  for (const id of ['27', '28', '31']) {
    const event = new MessageEvent('progress', { data: '{}', lastEventId: id });
    source.handlers.get('progress')!(event);
  }
  expect(listener.mock.calls.map(([event]) => event.event))
    .toEqual(['progress', 'progress', 'sync_required', 'progress']);
});


it('retries a synchronous EventSource construction failure with a fresh token', async () => {
  vi.stubGlobal('EventSource', class { constructor() { throw new Error('unavailable'); } });
  render([vi.fn()]);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  vi.stubGlobal('EventSource', FakeEventSource);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(eventsAccessUrl).toHaveBeenCalledTimes(2);
  expect(FakeEventSource.instances).toHaveLength(1);
});

it('isolates a failing subscriber during initial sync and updates', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const healthy = vi.fn();
  render([() => { throw new Error('subscriber'); }, healthy]);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  latest().onopen!();
  latest().emit('temp_updated', '{"agent_id":"a"}');
  expect(healthy.mock.calls.map(([evt]) => evt.event)).toEqual(['sync_required', 'temp_updated']);
  expect(report).toHaveBeenCalledTimes(2);
});
