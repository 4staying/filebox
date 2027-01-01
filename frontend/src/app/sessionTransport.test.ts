import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '../api/client';
import { createFileboxSessionTransport } from './sessionTransport';
import type { SessionManagerResponse } from '../components/session_manager/api/protocol';
import type { TranscriptChunk } from '../components/session_manager/types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe('createFileboxSessionTransport', () => {
  it('posts SessionManagerRequest envelopes to the Agent endpoint with X-CSRF-Token', async () => {
    setCsrfToken('csrf-test-token');
    const payload: SessionManagerResponse = { type: 'sessions', sessions: [] };
    const spy = vi.fn(async () => jsonResponse(payload));
    vi.stubGlobal('fetch', spy);

    const transport = createFileboxSessionTransport('agent A/1');
    const res = await transport.send({ type: 'list_sessions' });

    expect(res).toEqual(payload);
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/agents/agent%20A%2F1/session-manager');
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('csrf-test-token');
    expect(JSON.parse(String(init.body))).toEqual({ type: 'list_sessions' });
  });

  it('streams transcript pages progressively through onChunk until done', async () => {
    const pages: SessionManagerResponse[] = [
      {
        type: 'transcript_page',
        page: {
          nextCursor: 1,
          total: 2,
          done: false,
          chunks: [
            { type: 'header', total: 2, turns: [], cached: true, parseMs: 1 },
            { type: 'messages', start: 0, messages: [{ role: 'user', content: 'one' }] },
          ],
        },
      },
      {
        type: 'transcript_page',
        page: {
          nextCursor: 2,
          total: 2,
          done: true,
          chunks: [
            { type: 'messages', start: 1, messages: [{ role: 'assistant', content: 'two' }] },
            { type: 'done', payloadBytes: 128 },
          ],
        },
      },
    ];
    const spy = vi.fn()
      .mockResolvedValueOnce(jsonResponse(pages[0]))
      .mockResolvedValueOnce(jsonResponse(pages[1]));
    vi.stubGlobal('fetch', spy);

    const transport = createFileboxSessionTransport('agent1');
    const chunks: TranscriptChunk[] = [];
    await transport.streamMessages?.({ providerId: 'codex', sourcePath: '/s.jsonl' }, (c) => chunks.push(c));

    expect(spy).toHaveBeenCalledTimes(2);
    expect(chunks.map((c) => c.type)).toEqual(['header', 'messages', 'messages', 'done']);
    const requests = spy.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(requests[0]).toMatchObject({ cursor: 0, maxBytes: 512 * 1024 });
    expect(requests[1]).toMatchObject({ cursor: 1, maxBytes: 2 * 1024 * 1024 });
  });

  it('exports Markdown locally in the browser without calling Hub fetch', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const transport = createFileboxSessionTransport('agent1');
    const res = await transport.send({ type: 'export_session_markdown', defaultName: '../../my notes', content: '# hi' });

    expect(res.type).toBe('markdown_export');
    if (res.type === 'markdown_export') expect(res.result.fileName).toBe('my notes.md');
    expect(spy).not.toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });

  it('surfaces Hub error messages on non-2xx responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'backend_offline', message: 'Agent offline.' }, 503)));
    const transport = createFileboxSessionTransport('agent-offline');
    await expect(transport.send({ type: 'list_sessions' })).rejects.toThrow('Agent offline.');
  });
});

describe('Sessions network isolation', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    [409, 'agent_busy', 'Session browsing is busy', 2],
    [504, 'request_timeout', 'Session request timed out', 4],
    [503, 'session_unavailable', 'Session data connection interrupted', 4],
  ] as const)('retries transient page %s failures up to a strict fetch cap without inline amplification', async (status, error, hint, expectedCalls) => {
    vi.useFakeTimers();
    const spy = vi.fn(async () => jsonResponse({ error, message: hint }, status));
    vi.stubGlobal('fetch', spy);
    const transport = createFileboxSessionTransport('a');
    const pending = expect(transport.streamMessages!(
      { providerId: 'codex', sourcePath: 'a' }, vi.fn(),
    )).rejects.toThrow(hint);
    await vi.advanceTimersByTimeAsync(120_000);
    await pending;
    expect(spy.mock.calls.length).toBe(expectedCalls);
  });

  it('never retries backend_offline on transcript pages', async () => {
    vi.useFakeTimers();
    const spy = vi.fn(async () => jsonResponse({ error: 'backend_offline', message: 'Agent offline' }, 503));
    vi.stubGlobal('fetch', spy);
    const transport = createFileboxSessionTransport('a');
    const pending = expect(transport.streamMessages!(
      { providerId: 'codex', sourcePath: 'a' }, vi.fn(),
    )).rejects.toThrow('Agent offline');
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
    expect(spy.mock.calls.length).toBe(1);
  });

  it('recovers a stalled transcript page without discarding earlier chunks', async () => {
    vi.useFakeTimers();
    const page = {
      type: 'transcript_page',
      page: {
        total: 1, nextCursor: 1, done: true,
        chunks: [
          { type: 'header', total: 1, turns: [] },
          { type: 'messages', start: 0, messages: [{ role: 'user', content: 'hi' }] },
          { type: 'done' },
        ],
      },
    };
    const spy = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(page));
    vi.stubGlobal('fetch', spy);
    const chunks: TranscriptChunk[] = [];
    const pending = createFileboxSessionTransport('a').streamMessages!(
      { providerId: 'codex', sourcePath: 'a' }, (c) => chunks.push(c),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await pending;
    expect(spy).toHaveBeenCalledTimes(2);
    expect(chunks.some((c) => c.type === 'done')).toBe(true);
  });

  it('bounds inflight requests, reserves capacity for non-images and removes queued cancellations', async () => {
    const finish: Array<(r: Response) => void> = [];
    const spy = vi.fn(() => new Promise<Response>(resolve => finish.push(resolve)));
    vi.stubGlobal('fetch', spy);
    const t = createFileboxSessionTransport('a');
    const image = {
      type: 'get_session_image', providerId: 'codex', sourcePath: 'a',
      image: { source: { kind: 'local_file', path: '1.png' }, mediaType: 'image/png', size: 1 },
    } as const;
    const first = t.send(image);
    const second = t.send(image);
    const list = t.send({ type: 'list_sessions' });
    const queuedSearch = t.send({ type: 'search_session_content', requestId: 'q', query: 'test' });
    await t.send({ type: 'cancel_session_content_search', requestId: 'q' });
    await expect(queuedSearch).rejects.toMatchObject({ name: 'AbortError' });
    const controller = new AbortController();
    const pending = t.send({ type: 'get_settings' }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(spy).toHaveBeenCalledTimes(2);
    finish[1](jsonResponse({ type: 'sessions', sessions: [] }));
    await expect(list).resolves.toMatchObject({ type: 'sessions' });
    expect(spy).toHaveBeenCalledTimes(2);
    finish[0](jsonResponse({ type: 'image', data: 'AA==' }));
    await first;
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3));
    finish[2](jsonResponse({ type: 'image', data: 'AQ==' }));
    await second;
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('rejects a non-advancing page without looping or publishing partial data', async () => {
    const spy = vi.fn(async () => jsonResponse({
      type: 'transcript_page',
      page: { total: 5, nextCursor: 0, done: false, chunks: [{ type: 'header', total: 5 }] },
    }));
    vi.stubGlobal('fetch', spy);
    const t = createFileboxSessionTransport('a');
    const onChunk = vi.fn();
    await expect(t.streamMessages!({ providerId: 'codex', sourcePath: 'a' }, onChunk)).rejects.toThrow('advancing');
    expect(onChunk).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('never splices two same-length transcript versions together', async () => {
    const spy = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ type: 'transcript_page', page: {
        snapshot: 'before', total: 2, nextCursor: 1, done: false,
        chunks: [{ type: 'header', total: 2 }, { type: 'messages', start: 0, messages: [{}] }],
      } }))
      .mockResolvedValueOnce(jsonResponse({ type: 'transcript_page', page: {
        snapshot: 'after', total: 2, nextCursor: 2, done: true,
        chunks: [{ type: 'messages', start: 1, messages: [{}] }, { type: 'done' }],
      } }));
    vi.stubGlobal('fetch', spy);
    const onChunk = vi.fn();
    await expect(createFileboxSessionTransport('a').streamMessages!(
      { providerId: 'codex', sourcePath: 'a' }, onChunk,
    )).rejects.toThrow('changed or expired');
    expect(onChunk).toHaveBeenCalledTimes(2);
  });

  it('never overlaps slow status polls and aborts the active one on unmount', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const spy = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      signal = init.signal!;
      signal.addEventListener('abort', () => reject(signal?.reason));
    }));
    vi.stubGlobal('fetch', spy);
    const stop = createFileboxSessionTransport('a').subscribeIndexStatus!(vi.fn());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spy).toHaveBeenCalledTimes(1);
    stop();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('retries a lost Sessions socket once for reads only, without replaying settings writes', async () => {
  const lost = () => jsonResponse({ error: 'session_unavailable', message: 'Disconnected' }, 503);
  const spy = vi.fn()
    .mockResolvedValueOnce(lost())
    .mockResolvedValueOnce(jsonResponse({ type: 'sessions', sessions: [] }))
    .mockResolvedValueOnce(lost());
  vi.stubGlobal('fetch', spy);
  const t = createFileboxSessionTransport('a', 'original-registration');
  await expect(t.send({ type: 'list_sessions' })).resolves.toMatchObject({ type: 'sessions' });
  await expect(t.send({ type: 'update_settings', settings: { sessionContentSearchEnabled: false } }))
    .rejects.toThrow('Disconnected');
  expect(spy).toHaveBeenCalledTimes(3);
  for (const [, init] of spy.mock.calls) {
    expect(new Headers(init.headers).get('X-Filebox-Registration')).toBe('original-registration');
  }
});
