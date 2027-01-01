// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), Filebox browser integration tests.
// <FILEBOX_SPECIFIC_CODE>
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionManagerTransportProvider, type SessionManagerTransport } from './api/transport';
import { useSessionsQuery } from './compat/query';
import { LocalQueryClient } from './queryRuntime';
import { useVirtualizer } from './virtualizer';
import { splitFencedCode } from './reader/SessionMarkdown';

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => { vi.unstubAllGlobals(); });

it('routes identical query keys to their own Agent, even with concurrent mounts', async () => {
  const make = (id: string): SessionManagerTransport => ({
    send: async () => ({ type: 'sessions', sessions: [{ providerId: 'dsh', sessionId: id }] }),
  });
  function List() {
    return <div>{useSessionsQuery().data?.[0]?.sessionId}</div>;
  }
  const el = document.createElement('div');
  const root = createRoot(el);
  await act(async () => root.render(<>
    <SessionManagerTransportProvider transport={make('first')}><List /></SessionManagerTransportProvider>
    <SessionManagerTransportProvider transport={make('second')}><List /></SessionManagerTransportProvider>
  </>));
  expect(el.textContent).toBe('firstsecond');
  act(() => root.unmount());
});

it('discards late results, cancels unfinished reads and never replays an inactive search', async () => {
  const client = new LocalQueryClient();
  const entry = client.getOrCreate<string>(['sessionContentSearch', 'old']);
  let finish!: (value: string) => void;
  const old = client.run(entry, () => new Promise<string>(resolve => { finish = resolve; }));
  await Promise.resolve();
  const refresh = vi.fn(async () => 'new');
  await client.run(entry, refresh, true);
  finish('stale');
  await expect(old).rejects.toMatchObject({ name: 'AbortError' });
  expect(entry.data).toBe('new');
  client.release(entry);
  await client.invalidateQueries({ queryKey: ['sessionContentSearch'] });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(entry.key)).toBeUndefined();
  const reading = client.getOrCreate(['sessionTranscript', 'a']);
  client.setQueryData(reading.key, { done: false });
  const request = client.run(reading, async () => 'aborted');
  client.release(reading);
  await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  expect(client.getQueryData(reading.key)).toBeUndefined();
});

it('coalesces progress updates without starving an in-flight search', async () => {
  const client = new LocalQueryClient();
  const key = ['sessionContentSearch', 'slow'];
  const entry = client.getOrCreate<string>(key);
  entry.listeners.add(() => {});
  let finish!: (value: string) => void;
  const read = vi.fn(async () => 'latest')
    .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const pending = client.run(entry, read);
  await Promise.resolve();
  const changes = [client.invalidateQueries(), client.invalidateQueries()];
  expect(entry.controller?.signal.aborted).toBe(false);
  finish('first');
  await Promise.all([pending, ...changes]);
  await entry.promise;
  expect(read).toHaveBeenCalledTimes(2);
  expect(entry.data).toBe('latest');
});

it('scrolls a 10,000 row list without measuring all rows on each scroll', () => {
  const rows = Array.from({ length: 10_000 }, (_, i) => i);
  const estimate = vi.fn(() => 20);
  const el = document.createElement('div');
  const root = createRoot(el);
  function List() {
    const v = useVirtualizer({ rows, count: rows.length, getScrollElement: () => el, estimateSize: estimate });
    return <div>{v.range?.startIndex}</div>;
  }
  act(() => root.render(<List />));
  expect(estimate).toHaveBeenCalledTimes(rows.length);
  estimate.mockClear();
  for (const index of [200, 9800, 4]) {
    el.scrollTop = 20 * index;
    act(() => { el.dispatchEvent(new Event('scroll')); });
    expect(el.textContent).toBe(String(index));
  }
  expect(estimate).not.toHaveBeenCalled();
  act(() => root.unmount());
});

it('keeps a distant jump aligned through measurement and yields to manual scrolling', () => {
  const rows = Array.from({ length: 100 }, (_, i) => i);
  const el = document.createElement('div');
  const root = createRoot(el);
  el.scrollTo = vi.fn((options: ScrollToOptions) => { el.scrollTop = options.top ?? 0; }) as typeof el.scrollTo;
  let list!: ReturnType<typeof useVirtualizer>;
  function List() {
    list = useVirtualizer({
      rows, count: rows.length, getScrollElement: () => el, estimateSize: () => 20,
      paddingEnd: 64, observeElementRect: (_, notify) => {
        notify({ width: 412, height: 400 });
        return () => {};
      },
    });
    return null;
  }
  const row = document.createElement('div');
  row.dataset.index = '97';
  let height = 3200;
  row.getBoundingClientRect = () => ({ height }) as DOMRect;
  act(() => root.render(<List />));
  list.scrollToIndex(99, { align: 'end' });
  act(() => { el.dispatchEvent(new Event('scroll')); });
  expect(el.scrollTop).toBe(1664);
  act(() => { list.measureElement(row); });
  expect(el.scrollTop).toBe(4844);
  expect(list.range?.endIndex).toBe(99);
  el.scrollTop = 200;
  act(() => { el.dispatchEvent(new Event('scroll')); });
  height += 500;
  act(() => { list.measureElement(row); });
  expect(el.scrollTop).toBe(200);
  expect(list.range?.startIndex).toBe(10);
  act(() => root.unmount());
});

it('preserves nested fences, indentation and unclosed blocks like cc-switch', () => {
  expect(splitFencedCode('  text\r\n~~~~md\r\n~~~\r\n~~~~\r\n~~~js\n x')).toEqual([
    { type: 'text', text: '  text' },
    { type: 'code', language: 'md', code: '~~~' },
    { type: 'code', language: 'js', code: ' x' },
  ]);
});
// </FILEBOX_SPECIFIC_CODE>
