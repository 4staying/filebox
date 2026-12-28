import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from './client';
import { convertOfficePreview, fetchPreviewBody } from './preview';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('decodes only the full retried response and bypasses HTTP cache on refresh', async () => {
  const raw = vi.fn()
    .mockResolvedValueOnce(new Response('short', { headers: { 'content-length': '42' } }))
    .mockResolvedValueOnce(new Response('finished', { headers: { 'content-length': '8' } }));
  vi.stubGlobal('fetch', raw);
  const retry = vi.fn();
  const result = fetchPreviewBody('/file', 'a', true, true, new AbortController().signal, vi.fn(), retry);
  await vi.runAllTimersAsync();
  expect(await result).toMatchObject({ data: null, text: 'finished' });
  expect(raw).toHaveBeenCalledTimes(2);
  expect(raw.mock.calls[0][1]).toMatchObject({ cache: 'no-store', credentials: 'include' });
  expect(retry).toHaveBeenCalledTimes(1);
});

it.each(['9', undefined])('stops an oversized download without retrying (Content-Length %s)', async length => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(8));
      controller.enqueue(new Uint8Array(1));
    },
    cancel,
  });
  const raw = vi.fn().mockResolvedValue(new Response(stream, {
    headers: length ? { 'content-length': length } : {},
  }));
  vi.stubGlobal('fetch', raw);
  const progress = vi.fn();
  await expect(fetchPreviewBody('/file', 'a', true, false, new AbortController().signal, progress, vi.fn(), 8))
    .rejects.toMatchObject({ error: 'preview_size_changed', retryable: false });
  expect(cancel).toHaveBeenCalledOnce();
  expect(raw).toHaveBeenCalledOnce();
  expect(progress.mock.calls.map(([n]) => n)).toEqual(length ? [] : [0, 8]);
});

it('cancels a queued Office conversion without starting LibreOffice', async () => {
  const convert = vi.spyOn(api, 'officeConvert');
  const job = new AbortController();
  const result = convertOfficePreview('a', 'root', '/f.docx', false, job.signal, vi.fn());
  job.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await vi.runAllTimersAsync();
  expect(convert).not.toHaveBeenCalled();
});

it('retries busy responses, preserves reconvert intent and cancels only the active Office request', async () => {
  const cancel = vi.spyOn(api, 'cancelRequest').mockRejectedValueOnce({ status: 404 }).mockResolvedValue({ ok: true });
  const convert = vi.spyOn(api, 'officeConvert').mockRejectedValueOnce({ error: 'agent_busy' })
    .mockImplementation((_agent, _root, _path, _reqId, _nonce, _force, signal) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
  const job = new AbortController();
  const result = convertOfficePreview('a', 'root', '/f.docx', true, job.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(300);
  expect(convert).toHaveBeenCalledTimes(2);
  expect(convert.mock.calls[1][5]).toBe(true);
  expect(convert.mock.calls[0][3]).not.toBe(convert.mock.calls[1][3]);
  job.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await vi.runAllTimersAsync();
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(cancel.mock.calls[0][1]).toBe(convert.mock.calls[1][3]);
  expect(cancel.mock.calls[1][1]).toBe(convert.mock.calls[1][3]);
});
