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

const FAST_SCAN_TYPES = new Set([
  'start_session_scan', 'get_session_scan_status', 'list_session_page',
  'pause_session_scan', 'resume_session_scan', 'cancel_session_scan',
  'retry_session_provider', 'skip_session_provider', 'get_session_cache_info',
  'control_session_index', 'get_session_index_status', 'clear_session_cache',
]);

export function createFileboxSessionTransport(agentId: string, registrationId?: string, supportsScanTasks = false): SessionManagerTransport {
  const endpoint = '/api/agents/' + encodeURIComponent(agentId) + '/session-manager';

  // HTTP/1.1 shares a small per-origin connection budget with file
  // previews and forwarded apps. Keep one of our two slots free of images.
  type Waiting = { image: boolean; searchId?: string; abort: () => void; start: () => void };
  const queue = new Set<Waiting>();
  let active = 0;
  let imageActive = false;
  // Memory-only scan/status requests bypass the 2 heavy browser slots and have
  // their own small bounded budget, so a slow transcript or metadata read
  // never delays cancel, pause or progress queries.
  const fastQueue = new Set<Waiting>();
  let fastActive = 0;
  function drain() {
    for (const item of queue) {
      if (active >= 2) break;
      if (item.image && imageActive) continue;
      item.start();
    }
    for (const item of fastQueue) {
      if (fastActive >= 4) break;
      item.start();
    }
  }

  const send = (req: SessionManagerRequest, signal?: AbortSignal): Promise<SessionManagerResponse> => {
    if (signal?.aborted) return Promise.reject(abortError());
    if (FAST_SCAN_TYPES.has(req.type)) {
      if (fastQueue.size >= 24) return Promise.reject(new Error('Session status requests are busy. Please retry.'));
      return new Promise((resolve, reject) => {
        const remove = () => { fastQueue.delete(item); clearTimeout(timer); signal?.removeEventListener('abort', abort); };
        const abort = () => { remove(); reject(abortError()); };
        const timer = setTimeout(() => { remove(); reject(new Error('Session status request timed out. Please retry.')); }, 20_000);
        const item = { image: false, abort, start() {
          remove();
          fastActive++;
          void perform(req, signal, true, true).then(resolve, reject).finally(() => { fastActive--; drain(); });
        } };
        signal?.addEventListener('abort', abort, { once: true });
        fastQueue.add(item);
        drain();
      });
    }
    if (req.type === 'export_session_markdown') return perform(req, signal);
    if (req.type === 'cancel_session_content_search') {
      // A search cancelled while still queued never reached the Agent.
      for (const item of queue) {
        if (item.searchId === req.requestId) {
          item.abort();
          return Promise.resolve({ type: 'ack' });
        }
      }
    }
    const image = req.type === 'get_session_image';
    if (queue.size >= 32) return Promise.reject(new Error('Session queue is full. Please retry.'));
    return new Promise((resolve, reject) => {
      const remove = () => {
        queue.delete(item);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const abort = () => { remove(); reject(abortError()); };
      const timer = setTimeout(() => {
        remove();
        reject(new Error('Session queue is busy. Please retry.'));
      }, 30_000);
      const searchId = req.type === 'search_session_content' ? req.requestId : undefined;
      const item = { image, searchId, abort, start() {
        remove();
        active++;
        if (image) imageActive = true;
        void perform(req, signal).then(resolve, reject).finally(() => {
          active--;
          if (image) imageActive = false;
          drain();
        });
      } };
      signal?.addEventListener('abort', abort, { once: true });
      queue.add(item);
      drain();
    });
  };

  const perform = async (req: SessionManagerRequest, signal?: AbortSignal, retry = true, fast = false): Promise<SessionManagerResponse> => {
    // Markdown export never needs a server write or a >1 MiB Hub body; do it in the browser.
    if (signal?.aborted) throw abortError();
    if (req.type === 'export_session_markdown') {
      const fileName = sanitizeFileName(req.defaultName);
      downloadText(fileName, req.content);
      return { type: 'markdown_export', result: { fileName, content: req.content } };
    }

    // A hung browser-to-Hub connection should surface a retryable failure.
    // Once bytes arrive, only a lack of progress counts as a stall.
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const headerTimeoutMs = fast ? 20_000 : 135_000;
    const stallTimeoutMs = fast ? 15_000 : 45_000;
    let timer = setTimeout(abort, headerTimeoutMs);
    let response: Response;
    let body: LooseResponse | null;
    try {
      response = await fetch(endpoint, withCsrf({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Accept: 'application/json',
          ...(registrationId ? { 'X-Filebox-Registration': registrationId } : {}),
        },
        body: JSON.stringify(req),
        signal: controller.signal,
      }));
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let json = '';
      let size = 0;
      while (reader) {
        clearTimeout(timer);
        timer = setTimeout(abort, stallTimeoutMs);
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 16 * 1024 * 1024) {
          await reader.cancel();
          throw new Error('Session response exceeds 16 MiB.');
        }
        json += decoder.decode(chunk.value, { stream: true });
      }
      try { body = JSON.parse(json + decoder.decode()); } catch { body = null; }
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (controller.signal.aborted) throw new Error('Session request stalled. Please retry.');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    if (!response.ok) {
      // An idle lane can disappear between handoff and first response.
      // Only replay safe reads once. Never retry mutations, saturation or
      // a timed-out scan that may still be running on the Agent.
      if (retry && response.status === 503 && body?.error === 'session_unavailable' &&
          (req.type === 'read_session_transcript_page' || req.type === 'get_session_block_content' ||
           req.type === 'get_session_image' || req.type === 'get_settings' || req.type === 'list_sessions' ||
           (fast && (req.type === 'list_session_page' || req.type === 'get_session_scan_status' ||
                     req.type === 'get_session_index_status' || req.type === 'get_session_cache_info')))) {
        return perform(req, signal, false, fast);
      }
      if (req.type === 'read_session_transcript_page' && response.status === 409 && body?.error === 'agent_busy') {
        throw new Error('Session browsing is busy on this Agent. Please retry shortly.');
      }
      if (req.type === 'read_session_transcript_page' && body?.error === 'request_timeout') {
        throw new Error('The Agent did not return the next page in time. A slow read may still be running. Please retry shortly.');
      }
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
    let total: number | undefined;
    let snapshot: string | undefined;
    for (;;) {
      if (signal?.aborted) throw abortError();
      const res = await send(
        {
          type: 'read_session_transcript_page',
          providerId: params.providerId,
          sourcePath: params.sourcePath,
          cursor,
          // A slow mount can outlast the idle uplink observed at request
          // time. Bound the first burst even if foreground traffic starts
          // during that read, then let the Agent size subsequent pages.
          maxBytes: cursor === 0 ? 32 * 1024 : 1024 * 1024,
        },
        signal,
      );
      if (res.type === 'transcript_page') {
        const page = res.page;
        if (cursor === 0) snapshot = page.snapshot;
        else if (page.snapshot !== snapshot) {
          throw new Error('Transcript changed or expired during reading. Please reload.');
        }
        total ??= page.total;
        let next = cursor;
        let header = cursor !== 0;
        let done = false;
        for (const chunk of page.chunks) {
          if (done) throw new Error('Unexpected transcript data after completion.');
          if (chunk.type === 'header' && !header && chunk.total === total) header = true;
          else if (chunk.type === 'messages' && header && chunk.start === next) next += chunk.messages.length;
          else if (chunk.type === 'done' && header) done = true;
          else throw new Error('Invalid transcript sequence. Please reload.');
        }
        if (!Number.isSafeInteger(total) || total !== page.total || next !== page.nextCursor ||
            next > total || done !== (next === total) || page.done !== done || (!done && next <= cursor)) {
          throw new Error('Transcript changed or stopped advancing. Please reload.');
        }
        for (const chunk of page.chunks) {
          if (signal?.aborted) throw abortError();
          onChunk(chunk);
        }
        if (res.page.done) return;
        cursor = res.page.nextCursor;
        continue;
      }
      throw new Error('Unexpected response for transcript page.');
    }
  };

  const subscribeIndexStatus: SessionManagerTransport['subscribeIndexStatus'] = (listener) => {
    const controller = new AbortController();
    let lastKey = '';
    let timer: ReturnType<typeof setTimeout>;
    let delay = 1000;
    const poll = async () => {
      try {
        if (document.hidden) {
          delay = 10_000;
          return;
        }
        const res = await send({ type: 'get_session_index_status' }, controller.signal);
        if (controller.signal.aborted || res.type !== 'index_status') return;
        const st = res.status;
        const key = (st.running ? '1' : '0') + ':' + st.processed + ':' + st.total + ':' + (st.state ?? '') + ':' + (st.indexedSources ?? '') + ':' + (st.indexedMessages ?? '') + ':' + (st.throttleReason ?? '') + ':' + (st.error ?? '') + ':' + (st.currentProvider ?? '');
        delay = st.running ? 1500 : 5000;
        if (key !== lastKey) {
          lastKey = key;
          listener(st);
        }
      } catch {
        delay = Math.min(delay * 2, 30_000);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, delay);
      }
    };
    const onVisible = () => {
      if (!document.hidden && !controller.signal.aborted) {
        clearTimeout(timer);
        delay = 1000;
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  };

  return { send, streamMessages, subscribeIndexStatus, handlesDownload: true, pagedOnly: true, supportsScanTasks };
}
