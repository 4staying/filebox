import { cancelRequest, officeConvert, withCsrf } from './client';
import { fetchWithRetry, sleepMs } from './retry';

// Stream a Response body, reporting byte progress as Hub FileChunks arrive.
// The returned buffer is the complete body: if the hub advertised
// Content-Length, a short read is an error (retryable) so callers never
// hand a truncated PDF/image to a decoder.
export async function readBodyWithProgress(
  res: Response,
  onProgress: (received: number, total: number | null) => void,
  maxBytes = Infinity,
): Promise<ArrayBuffer> {
  // A file can grow between stat and GET, including on a retried request.
  const checkSize = (size: number, stream?: Pick<ReadableStream, 'cancel'> | null) => {
    if (size <= maxBytes) return;
    void stream?.cancel().catch(() => {});
    throw { error: 'preview_size_changed', retryable: false };
  };
  const rawLength = res.headers.get('content-length');
  const parsedLength = rawLength != null && rawLength.trim() !== ''
    ? Number(rawLength)
    : NaN;
  const total = Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : null;
  if (total !== null) checkSize(total, res.body);
  onProgress(0, total);
  const reader = res.body?.getReader();
  let receivedBytes = 0;
  const chunks: Uint8Array[] = [];
  let lastShown = 0;
  let lastAt = 0;
  const report = (n: number, force = false) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (force || lastShown === 0 || n - lastShown >= 256 * 1024 || now - lastAt >= 100) {
      onProgress(n, total);
      lastShown = n;
      lastAt = now;
    }
  };
  if (!reader) {
    const buf = await res.arrayBuffer();
    receivedBytes = buf.byteLength;
    checkSize(receivedBytes);
    if (total != null && receivedBytes !== total) {
      throw incompleteDownloadError(receivedBytes, total);
    }
    onProgress(receivedBytes, total ?? receivedBytes);
    return buf;
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      checkSize(receivedBytes + value.byteLength, reader);
      chunks.push(value);
      receivedBytes += value.byteLength;
      report(receivedBytes);
    }
  }
  if (total != null && receivedBytes !== total) {
    throw incompleteDownloadError(receivedBytes, total);
  }
  const out = new ArrayBuffer(receivedBytes);
  const view = new Uint8Array(out);
  let offset = 0;
  for (const chunk of chunks) {
    view.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress(receivedBytes, total ?? receivedBytes);
  return out;
}

function incompleteDownloadError(received: number, total: number) {
  return {
    error: 'request_stalled',
    message: `File download incomplete (${received} of ${total} bytes).`,
    retryable: true,
  };
}


export function fetchPreviewBody(
  url: string,
  agentId: string,
  asText: boolean,
  refresh: boolean,
  signal: AbortSignal,
  progress: (received: number, total: number | null) => void,
  retry: () => void,
  maxBytes = Infinity,
) {
  return fetchWithRetry(url, withCsrf({ signal, cache: refresh ? 'no-store' : 'default' }), {
    maxAttempts: asText ? 5 : 3,
    // Slow, live streams have no wall clock deadline. Hub/Agent detect stalls.
    maxDurationMs: null,
    agentId,
    consume: async (res) => {
      const bytes = await readBodyWithProgress(res, progress, maxBytes);
      signal.throwIfAborted();
      return {
        data: asText ? null : bytes,
        text: asText ? new TextDecoder().decode(bytes) : null,
        mime: res.headers.get('content-type') || '',
      };
    },
    onRetry: retry,
  });
}

const OFFICE_START_DEBOUNCE_MS = 200;
const OFFICE_BUSY_RETRY_DELAYS_MS = [100, 200, 400, 800, 1_200, 1_600, 2_000] as const;

function createRequestUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function cancelOfficeRequest(agentId: string, reqId: string): Promise<void> {
  // The convert POST is issued first, but a very fast click can put /cancel on
  // the wire before the Hub has inserted the pending request. Retry only that
  // narrow 404 race; all other failures remain best-effort and bounded.
  for (const delay of [0, 50, 150]) {
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      await cancelRequest(agentId, reqId);
      return;
    } catch (error: unknown) {
      const status =
        typeof error === 'object' && error !== null && 'status' in error
          ? (error as { status?: unknown }).status
          : undefined;
      if (status !== 404) return;
    }
  }
}


// One conversion per source version. The client-generated request id allows
// cancellation before the Hub's first progress event, including during SSE gaps.
export async function convertOfficePreview(
  agentId: string, root: string, path: string, force: boolean,
  signal: AbortSignal, progress: (reqId: string | null, message: string) => void,
) {
  await sleepMs(OFFICE_START_DEBOUNCE_MS, signal);
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const nonce = createRequestUuid();
    const reqId = `office_convert_${nonce}`;
    const abort = () => void cancelOfficeRequest(agentId, reqId);
    signal.addEventListener('abort', abort, { once: true });
    progress(reqId, 'Preparing preview…');
    try {
      return (await officeConvert(agentId, root, path, reqId, nonce, force, signal)).outputs;
    } catch (error) {
      const delay = OFFICE_BUSY_RETRY_DELAYS_MS[attempt];
      if ((error as { error?: string })?.error !== 'agent_busy' || delay == null) throw error;
    } finally {
      signal.removeEventListener('abort', abort);
    }
    progress(null, 'Waiting for the previous Office preview to stop…');
    await sleepMs(OFFICE_BUSY_RETRY_DELAYS_MS[attempt], signal);
  }
}
