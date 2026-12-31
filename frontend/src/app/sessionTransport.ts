// Filebox-owned HTTPS transport for the extracted session_manager UI (outside the upstream-sync tree).
// Uses X-CSRF-Token via withCsrf, streamed page pulls for large transcripts, and local Markdown download.
import { friendlyMessage, withCsrf } from '../api/client';
import type { SessionManagerTransport } from '../components/session_manager/api/transport';
import type { SessionManagerRequest, SessionManagerResponse } from '../components/session_manager/api/protocol';

type LooseResponse = SessionManagerResponse & { error?: string; message?: string };

function sanitizeFileName(name: string): string {
  const base = name.split('/').pop()?.split('\\').pop() ?? '';
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, '').replace(/^\.+/, '').trim();
  const stem = cleaned.replace(/\.md$/i, '');
  return (stem || 'session') + '.md';
}

function downloadText(fileName: string, content: string) {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function abortError(): DOMException {
  return new DOMException('Request aborted', 'AbortError');
}

export function createFileboxSessionTransport(agentId: string): SessionManagerTransport {
  const endpoint = '/api/agents/' + encodeURIComponent(agentId) + '/session-manager';

  const send = async (req: SessionManagerRequest, signal?: AbortSignal): Promise<SessionManagerResponse> => {
    // Markdown export never needs a server write or a >1 MiB Hub body; do it in the browser.
    if (req.type === 'export_session_markdown' as string) {
      const r = req as unknown as { defaultName: string; content: string };
      const fileName = sanitizeFileName(r.defaultName);
      downloadText(fileName, r.content);
      return { type: 'markdown_export', result: { fileName, content: r.content } };
    }

    const init: RequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(req),
      signal,
    };
    const response = await fetch(endpoint, withCsrf(init));
    const body = (await response.json().catch(() => null)) as LooseResponse | null;
    if (!response.ok) {
      const detail = body && typeof body.message === 'string' && body.message
        ? body.message
        : body
          ? friendlyMessage(body)
          : '';
      throw new Error(detail || ('Session request failed (HTTP ' + response.status + ')'));
    }
    if (!body) throw new Error('Invalid session response from Hub.');
    if (body.type === 'error' && typeof body.message === 'string') {
      throw new Error(body.message);
    }
    return body as SessionManagerResponse;
  };

  const streamMessages: SessionManagerTransport['streamMessages'] = async (
    params,
    onChunk,
    signal,
  ) => {
    let cursor = 0;
    for (;;) {
      if (signal?.aborted) throw abortError();
      const res = await send(
        {
          type: 'read_session_transcript_page',
          providerId: params.providerId,
          sourcePath: params.sourcePath,
          cursor,
          maxBytes: 1024 * 1024,
        },
        signal,
      );
      if (res.type === 'transcript_page') {
        for (const chunk of res.page.chunks) {
          if (signal?.aborted) throw abortError();
          onChunk(chunk);
        }
        if (res.page.done) return;
        if (res.page.nextCursor <= cursor) {
          throw new Error('Transcript pagination stopped advancing.');
        }
        cursor = res.page.nextCursor;
        continue;
      }
      throw new Error('Unexpected response for transcript page.');
    }
  };

  const subscribeIndexStatus: SessionManagerTransport['subscribeIndexStatus'] = (listener) => {
    let disposed = false;
    let lastKey = '';
    const poll = async () => {
      try {
        const res = await send({ type: 'get_session_index_status' });
        if (disposed || res.type !== 'index_status') return;
        const st = res.status;
        const key = (st.running ? '1' : '0') + ':' + st.processed + ':' + st.total;
        if (key !== lastKey) {
          lastKey = key;
          listener(st);
        }
      } catch {
        // Keep polling quietly on transient network errors; UI shows last status.
      }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  };

  return { send, streamMessages, subscribeIndexStatus };
}
