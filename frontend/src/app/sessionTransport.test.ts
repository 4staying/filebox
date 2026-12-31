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
    const secondBody = JSON.parse(String((spy.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(secondBody.cursor).toBe(1);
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
