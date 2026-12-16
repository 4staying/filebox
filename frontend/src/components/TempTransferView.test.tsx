import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { useSse } from '../state/events';
import { createUploadQueue, type UploadQueue } from '../state/uploadQueue';
import { TempTransferView } from './TempTransferView';

vi.mock('../state/events', () => ({ useSse: vi.fn() }));
vi.mock('../api/client', () => ({
  readCsrfFromCookie: () => null, fsList: vi.fn(), uploadTempFile: vi.fn(), cleanupTempFolder: vi.fn(),
  friendlyMessage: vi.fn((error: { error?: string }) => error.error || 'Transfer failed'),
}));
vi.mock('../state/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => ({ copiedPath: null, copyToClipboard: vi.fn() }),
}));
vi.mock('./FileDownloadLink', () => ({ FileDownloadLink: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let agent: api.AgentInfo;
let queue: UploadQueue;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function render(files?: File[]) {
  act(() => {
    root.render(<TempTransferView agent={agent} queue={queue} />);
  });
  if (files) act(() => queue.enqueue(agent, files));
}
// Allow a fixed batch window to elapse without completing deferred network calls.
const flushChanges = () => act(async () => { await vi.advanceTimersByTimeAsync(100); });
const clean = () => host.querySelector<HTMLButtonElement>('[aria-label="Clean the temp folder"]')!;
const uploadText = () => host.querySelector('[role="status"]')?.textContent;
const file = (name: string, size = 3) => new File(['x'.repeat(size)], name);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-01'));
  vi.clearAllMocks();
  vi.mocked(api.fsList).mockReset().mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(api.uploadTempFile).mockReset().mockResolvedValue({ ok: true, name: 'uploaded', size: 3 });
  vi.mocked(api.cleanupTempFolder).mockReset().mockResolvedValue({ ok: true, removed: 2, freed_bytes: 10 });
  host = document.createElement('div');
  root = createRoot(host);
  agent = { id: 'a', temp_root_name: 'temp', temp_target_id: 'original', temp_max_file_bytes: 5 } as api.AgentInfo;
  queue = createUploadQueue();
});
afterEach(() => {
  act(() => root.unmount());
  queue.reset();
  host.remove();
  vi.useRealTimers();
});

describe('TempTransferView queue', () => {
  it('cancels only this destination and releases the next job even if abort never settles', async () => {
    const first = deferred<Awaited<ReturnType<typeof api.uploadTempFile>>>();
    const upload = vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise);
    render([file('active'), file('waiting')]);
    act(() => queue.enqueue({ ...agent, id: 'b' }, [file('next')]));
    const cancel = Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Cancel uploads');
    await act(async () => cancel!.click());
    expect(upload.mock.calls[0][3]?.aborted).toBe(true);
    expect(upload.mock.calls.map(call => call[1].name)).toEqual(['active', 'next']);
    await act(async () => first.resolve({ ok: true, name: 'active', size: 3 }));
    expect(queue.snapshot().map(row => row.state)).toEqual(['error', 'error', 'done']);
    expect(uploadText()).toContain('Cancelled');
  });

  it('closes the queue synchronously on logout, including during a slow sign-out', async () => {
    const scope = new AbortController();
    const disconnect = queue.connect(scope.signal);
    const first = deferred<Awaited<ReturnType<typeof api.uploadTempFile>>>();
    const upload = vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise);
    queue.enqueue(agent, [file('active'), file('waiting')]);
    scope.abort();
    queue.enqueue(agent, [file('late')]);
    expect(upload.mock.calls[0][3]?.aborted).toBe(true);
    first.resolve({ ok: true, name: 'active', size: 3 });
    await first.promise;
    expect(queue.snapshot()).toEqual([]);
    expect(upload).toHaveBeenCalledTimes(1);
    disconnect();
  });

  it('never starts queued jobs for a removed or remapped destination', () => {
    const upload = vi.mocked(api.uploadTempFile).mockReturnValueOnce(new Promise(() => {}));
    queue.enqueue(agent, [file('active')]);
    queue.enqueue({ ...agent, id: 'b' }, [file('removed')]);
    queue.reconcile([{ ...agent, temp_root_path: '/replacement' }]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][3]?.aborted).toBe(true);
    expect(queue.snapshot()[0].message).toContain('Check the original folder');
    expect(queue.snapshot()[1].message).toBe('Cancelled');
  });

  it('bounds queued file handles and feedback without evicting active uploads', () => {
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(new Promise(() => {}));
    queue.enqueue(agent, Array.from({ length: 258 }, (_, i) => file(String(i))));
    expect(queue.snapshot().at(-1)?.message).toContain('2 files not queued');
    for (let i = 0; i < 512; i++) queue.enqueue(agent, [file('overflow')]);
    expect(queue.snapshot()).toHaveLength(512);
    expect(queue.snapshot().filter(row => row.state === 'uploading')).toHaveLength(256);
  });

  it.each(['success', 'failure'])('ignores stale listing %s while the latest listing is pending', async outcome => {
    const older = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    const newer = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    vi.mocked(api.fsList).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    render();
    await act(async () => {
      const [notify] = vi.mocked(useSse).mock.lastCall!;
      notify({ event: 'temp_updated', data: { agent_id: agent.id } });
    });
    expect(api.fsList).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (outcome === 'success') older.resolve({
        items: [{ name: 'removed.txt', entry_type: 'file', size: 3, modified: null, denied: false }],
        next_cursor: null,
      });
      else older.reject({ error: 'stale-list-error' });
    });
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Loading…');
    expect(host.textContent).not.toContain('removed.txt');
    expect(host.textContent).not.toContain('stale-list-error');
    await act(async () => { newer.reject({ error: 'current-list-error' }); });
    expect(host.textContent).not.toContain('Loading…');
    expect(host.textContent).toContain('current-list-error');
  });

  it('re-lists after the outstanding read and shows both completed uploads', async () => {
    const older = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    const newer = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    vi.mocked(api.fsList).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const firstEntry = { name: 'first-upload', entry_type: 'file', size: 3 } as api.FsEntry;
    const secondEntry = { name: 'second-upload', entry_type: 'file', size: 3 } as api.FsEntry;
    render([file('first-upload'), file('second-upload')]);
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(1);
    expect(api.uploadTempFile).toHaveBeenCalledTimes(2);
    await act(async () => { older.resolve({ items: [firstEntry], next_cursor: null }); });
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2);
    await act(async () => { newer.resolve({ items: [firstEntry, secondEntry], next_cursor: null }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(host.textContent).toContain('first-upload');
    expect(host.textContent).toContain('second-upload');
  });

  it('starts the next upload without waiting for the completed upload folder refresh', async () => {
    const first = deferred<api.TempUploadResult>();
    const second = deferred<api.TempUploadResult>();
    const refresh = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    vi.mocked(api.fsList).mockResolvedValueOnce({ items: [], next_cursor: null })
      .mockReturnValueOnce(refresh.promise);
    const files = [file('first'), file('second')];
    render(files);
    await act(async () => {});
    expect(api.uploadTempFile).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve({ ok: true, name: 'first', size: 3 }); });
    expect(api.uploadTempFile).toHaveBeenNthCalledWith(2, { agentId: 'a', targetId: 'original' }, files[1], expect.any(Function), expect.any(AbortSignal));
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2);
    expect(uploadText()).toBe('firstUploadedsecond0%');
    await act(async () => { second.resolve({ ok: true, name: 'second', size: 3 }); });
    expect(uploadText()).toBe('firstUploadedsecondUploaded');
    await act(async () => { refresh.resolve({ items: [], next_cursor: null }); });
    expect(uploadText()).toBe('firstUploadedsecondUploaded');
  });

  it.each([3, 6])('binds a %i-byte queued upload to its agent across a switch', async size => {
    const first = deferred<api.TempUploadResult>();
    const second = deferred<api.TempUploadResult>();
    const oldList = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    vi.mocked(api.fsList).mockReturnValueOnce(oldList.promise);
    const firstFile = file('agent-a');
    const secondFile = file('agent-b', size);
    render([firstFile]);
    const other = { ...agent, id: 'b', temp_root_name: 'other-temp', temp_max_file_bytes: 10 };
    await act(async () => {
      root.render(<TempTransferView agent={other} queue={queue} />);
      queue.enqueue(other, [secondFile]);
    });
    expect(api.uploadTempFile).toHaveBeenCalledExactlyOnceWith({ agentId: 'a', targetId: 'original' }, firstFile, expect.any(Function), expect.any(AbortSignal));
    expect(api.fsList).toHaveBeenLastCalledWith('b', 'other-temp', '/', 1000, undefined, false, expect.any(AbortSignal), 'original');
    expect(vi.mocked(api.fsList).mock.calls[0][6]?.aborted).toBe(true);
    await act(async () => { first.resolve({ ok: true, name: 'agent-a', size: 3 }); });
    expect(api.uploadTempFile).toHaveBeenNthCalledWith(2, { agentId: 'b', targetId: 'original' }, secondFile, expect.any(Function), expect.any(AbortSignal));
    expect(uploadText()).toBe('agent-b0%');
    act(() => { vi.mocked(api.uploadTempFile).mock.calls[0][2]!(1, 1); });
    expect(uploadText()).toBe('agent-b0%');
    await act(async () => { second.resolve({ ok: true, name: 'agent-b', size }); });
    expect(uploadText()).toBe('agent-bUploaded');
    await flushChanges();
    expect(vi.mocked(api.fsList).mock.calls.map(call => [call[0], call[1]]))
      .toEqual([['a', 'temp'], ['b', 'other-temp'], ['b', 'other-temp']]);
    await act(async () => {
      oldList.resolve({ items: [{
        name: 'stale-agent-a', entry_type: 'file', size: 3,
      } as api.FsEntry], next_cursor: 'stale' });
    });
    expect(host.textContent).not.toContain('stale-agent-a');
    expect(uploadText()).toBe('agent-bUploaded');
  });

  it('queues new batches behind every previously arrived file', async () => {
    const first = deferred<api.TempUploadResult>();
    const second = deferred<api.TempUploadResult>();
    const third = deferred<api.TempUploadResult>();
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    const files = [file('first'), file('second'), file('third'), file('fourth')];
    render(files.slice(0, 2));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    act(() => {
      queue.enqueue(agent, files.slice(2));
    });
    expect(api.uploadTempFile).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve({ ok: true, name: 'first', size: 3 }); });
    expect(api.uploadTempFile).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.uploadTempFile).mock.calls[1][1]).toBe(files[1]);
    await act(async () => { second.resolve({ ok: true, name: 'second', size: 3 }); });
    expect(api.uploadTempFile).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.uploadTempFile).mock.calls[2][1]).toBe(files[2]);
    await act(async () => { third.resolve({ ok: true, name: 'third', size: 3 }); });
    expect(vi.mocked(api.uploadTempFile).mock.calls.map(call => call[1])).toEqual(files);
    expect(uploadText()).toBe('firstUploadedsecondUploadedthirdUploadedfourthUploaded');
  });
  it('uploads sequentially and caps progress below completion until the upload resolves', async () => {
    const first = deferred<api.TempUploadResult>();
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise);
    const files = [file('first'), file('second')];
    render(files);
    await act(async () => {});
    expect(api.uploadTempFile).toHaveBeenCalledTimes(1);
    expect(queue.snapshot()).toHaveLength(2);
    const progress = vi.mocked(api.uploadTempFile).mock.calls[0][2]!;
    act(() => { progress(100, 100); });
    expect(uploadText()).toContain('99%');
    expect(uploadText()).not.toContain('100%');
    expect(uploadText()).not.toContain('Uploaded');
    await act(async () => { first.resolve({ ok: true, name: 'first', size: 3 }); });
    expect(api.uploadTempFile).toHaveBeenNthCalledWith(2, { agentId: 'a', targetId: 'original' }, files[1], expect.any(Function), expect.any(AbortSignal));
    expect(uploadText()).toBe('firstUploadedsecondUploaded');
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2); // mount + batched completions
  });

  it('rejects oversized files locally but continues with a file at the cap', async () => {
    const oversized = file('large', 6);
    const accepted = file('at-cap', 5);
    render([oversized, accepted]);
    await act(async () => {});
    expect(api.uploadTempFile).toHaveBeenCalledExactlyOnceWith({ agentId: 'a', targetId: 'original' }, accepted, expect.any(Function), expect.any(AbortSignal));
    expect(uploadText()).toContain('temp_file_too_large');
    expect(uploadText()).toContain('at-capUploaded');
  });

  it('continues after upload failure and clears completed/error rows after the display period', async () => {
    vi.mocked(api.uploadTempFile).mockRejectedValueOnce({ error: 'network_error' });
    render([file('failed'), file('next')]);
    await act(async () => {});
    expect(api.uploadTempFile).toHaveBeenCalledTimes(2);
    expect(uploadText()).toContain('network_error');
    expect(uploadText()).toContain('nextUploaded');
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(host.querySelector('[role="status"]')).toBeNull();
  });
});

describe('TempTransferView cleanup', () => {
  it.each(['success', 'failure'])('ignores late cleanup %s after switching agents', async outcome => {
    const pending = deferred<api.TempCleanupResult>();
    vi.mocked(api.cleanupTempFolder).mockReturnValueOnce(pending.promise);
    render();
    await act(async () => { clean().click(); });
    expect(clean().disabled).toBe(true);
    await act(async () => {
      root.render(<TempTransferView queue={queue} agent={{ ...agent, id: 'b', temp_root_name: 'other-temp' }} />);
    });
    expect(clean().disabled).toBe(false);
    await act(async () => {
      if (outcome === 'success') pending.resolve({ ok: true, removed: 2, freed_bytes: 10 });
      else pending.reject({ error: 'old-agent-error' });
    });
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(vi.mocked(api.fsList).mock.calls.map(call => call[0])).toEqual(['a', 'b']);
    expect(clean().disabled).toBe(false);
  });

  it('guards cleanup while busy, re-lists on success, and dismisses its result banner', async () => {
    const pending = deferred<api.TempCleanupResult>();
    vi.mocked(api.cleanupTempFolder).mockReturnValueOnce(pending.promise);
    render();
    await act(async () => {});
    act(() => { clean().click(); });
    expect(clean().disabled).toBe(true);
    act(() => { clean().click(); });
    expect(api.cleanupTempFolder).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve({ ok: true, removed: 2, freed_bytes: 10 }); });
    expect(clean().disabled).toBe(false);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('removed 2 items (10 B)');
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('shows cleanup failure, unlocks the control, and permits retry', async () => {
    vi.mocked(api.cleanupTempFolder).mockRejectedValueOnce({ error: 'backend_offline' });
    render();
    await act(async () => {});
    await act(async () => { clean().click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('backend_offline');
    expect(clean().disabled).toBe(false);
    await act(async () => { clean().click(); });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Cleaned the temp folder');
  });
});

function notifyUpdate(req_id?: string) {
  const [notify] = vi.mocked(useSse).mock.lastCall!;
  notify({ event: 'temp_updated', data: { agent_id: agent.id, req_id, operation: req_id ? 'upload' : undefined } });
}

describe('Transfer list refresh', () => {
  it('cancels the batch timer and aborts the listing on unmount', async () => {
    render();
    await act(async () => {});
    act(() => notifyUpdate('queued'));
    act(() => root.render(null));
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.fsList).mock.calls[0][6]?.aborted).toBe(true);
  });

  it('deduplicates cleanup and its replay while honoring a subsequent sync request', async () => {
    vi.mocked(api.cleanupTempFolder).mockResolvedValueOnce({
      ok: true, removed: 1, freed_bytes: 3, req_id: 'cleanup',
    });
    render();
    await act(async () => {});
    await act(async () => clean().click());
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2);
    act(() => notifyUpdate('cleanup'));
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(2);
    const [notify] = vi.mocked(useSse).mock.lastCall!;
    act(() => notify({ event: 'sync_required', data: {} }));
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(3);
  });

  it('collapses 256 replay events during a slow list into one trailing refresh', async () => {
    const slow = deferred<Awaited<ReturnType<typeof api.fsList>>>();
    vi.mocked(api.fsList).mockReturnValueOnce(slow.promise);
    render();
    await act(async () => {
      for (let i = 0; i < 256; i++) notifyUpdate(String(i));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.fsList).toHaveBeenCalledTimes(1);
    await act(async () => {
      slow.resolve({ items: [], next_cursor: null });
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.fsList).toHaveBeenCalledTimes(2);
  });

  it.each(['SSE first', 'HTTP first'])('deduplicates an upload across delayed notifications (%s)', async order => {
    const pending = deferred<api.TempUploadResult>();
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(pending.promise);
    render([file('one')]);
    await act(async () => {});
    const reply = () => pending.resolve({ ok: true, name: 'one', size: 3, req_id: 'job1' });
    const event = () => notifyUpdate('job1');
    await act(async () => {
      (order === 'SSE first' ? event : reply)();
      await vi.advanceTimersByTimeAsync(1000);
      (order === 'SSE first' ? reply : event)();
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.fsList).toHaveBeenCalledTimes(2); // mount + one upload
    await act(async () => {
      notifyUpdate('different-tab');
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.fsList).toHaveBeenCalledTimes(3);
  });

  it('coalesces an untagged legacy Hub event and upload reply in the same burst', async () => {
    vi.mocked(api.uploadTempFile).mockImplementationOnce(async () => {
      notifyUpdate();
      return { ok: true, name: 'one', size: 3 };
    });
    render([file('one')]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(api.fsList).toHaveBeenCalledTimes(2);
  });
});

describe('Transfer convergence', () => {
  const entry: api.FsEntry = {
    name: 'published.txt', entry_type: 'file', size: 3, denied: false, modified: null,
  };
  const snapshot = { items: [entry], next_cursor: null };

  it('publishes intermediate snapshots under continuous load and converges after the last change', async () => {
    let completed = 0;
    vi.mocked(api.fsList).mockImplementation(() => new Promise(resolve => {
      setTimeout(() => {
        completed++;
        resolve({ items: [{ ...entry, name: 'batch-' + completed }], next_cursor: null });
      }, 200);
    }));
    render();
    await act(async () => {
      for (let i = 0; i < 50; i++) {
        notifyUpdate(String(i));
        await vi.advanceTimersByTimeAsync(100);
      }
    });
    expect(host.textContent).toContain('batch-');
    expect(vi.mocked(api.fsList).mock.calls.length - completed).toBeLessThanOrEqual(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.textContent).toContain('batch-' + completed);
    expect(api.fsList).toHaveBeenCalledTimes(completed);
  });

  it('keeps the last good snapshot on a 200 Agent error and allows manual retry', async () => {
    vi.mocked(api.fsList).mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      items: [], next_cursor: null, error: 'agent_overloaded: file I/O queue is full',
    });
    render();
    await act(async () => {});
    act(() => notifyUpdate('change'));
    await flushChanges();
    expect(host.textContent).toContain('published.txt');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('agent_overloaded');
    act(() => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await flushChanges();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('No files yet');
  });

  it('retries a failed SSE read when the matching upload reply arrives later', async () => {
    const reply = deferred<api.TempUploadResult>();
    vi.mocked(api.uploadTempFile).mockReturnValueOnce(reply.promise);
    vi.mocked(api.fsList).mockResolvedValueOnce({ items: [], next_cursor: null })
      .mockRejectedValueOnce({ error: 'request_timeout' }).mockResolvedValue(snapshot);
    render([file('source.txt')]);
    await act(async () => {});
    act(() => notifyUpdate('upload'));
    await flushChanges();
    expect(host.textContent).toContain('request_timeout');
    await act(async () => reply.resolve({ ok: true, name: entry.name, size: 3, req_id: 'upload' }));
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('published.txt');
    act(() => notifyUpdate('upload'));
    await flushChanges();
    expect(api.fsList).toHaveBeenCalledTimes(3);
  });
});

it('does not publish a pre-cleanup snapshot even after the intermediate snapshot interval', async () => {
  const older = deferred<Awaited<ReturnType<typeof api.fsList>>>();
  vi.mocked(api.fsList).mockReturnValueOnce(older.promise);
  render();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
    const [notify] = vi.mocked(useSse).mock.lastCall!;
    notify({ event: 'temp_updated', data: { agent_id: agent.id, req_id: 'remote', operation: 'cleanup' } });
    older.resolve({
      items: [{ name: 'removed.txt', entry_type: 'file', size: 3, modified: null, denied: false }],
      next_cursor: null,
    });
  });
  expect(host.textContent).not.toContain('removed.txt');
  await flushChanges();
  expect(host.textContent).toContain('No files yet');
});

it('retries once when a matching notification arrives during a failed read', async () => {
  const failed = deferred<Awaited<ReturnType<typeof api.fsList>>>();
  vi.mocked(api.fsList).mockResolvedValueOnce({ items: [], next_cursor: null })
    .mockReturnValueOnce(failed.promise);
  render();
  await act(async () => {});
  act(() => notifyUpdate('same'));
  await flushChanges();
  act(() => notifyUpdate('same'));
  await act(async () => failed.reject({ error: 'request_timeout' }));
  await flushChanges();
  expect(api.fsList).toHaveBeenCalledTimes(3);
  act(() => notifyUpdate('same'));
  await flushChanges();
  expect(api.fsList).toHaveBeenCalledTimes(3);
});

it('does not acknowledge a discarded read if the trailing refresh fails', async () => {
  const older = deferred<Awaited<ReturnType<typeof api.fsList>>>();
  vi.mocked(api.fsList).mockResolvedValueOnce({ items: [], next_cursor: null })
    .mockReturnValueOnce(older.promise).mockRejectedValueOnce({ error: 'agent_overloaded' });
  render();
  await act(async () => {});
  act(() => notifyUpdate('first'));
  await flushChanges();
  act(() => notifyUpdate('second'));
  await act(async () => older.resolve({ items: [], next_cursor: null }));
  await flushChanges();
  expect(host.textContent).toContain('agent_overloaded');
  act(() => notifyUpdate('first'));
  await flushChanges();
  expect(api.fsList).toHaveBeenCalledTimes(4);
});

it('batches reconnection, agent registration and replay into one snapshot', async () => {
  render();
  await act(async () => {});
  const [notify] = vi.mocked(useSse).mock.lastCall!;
  act(() => {
    notify({ event: 'sync_required', data: {} });
    notify({ event: 'agent_connected', data: { agent_id: agent.id } });
    for (let i = 0; i < 256; i++) notifyUpdate(String(i));
  });
  await flushChanges();
  expect(api.fsList).toHaveBeenCalledTimes(2);
  act(() => {
    for (let i = 0; i < 256; i++) notifyUpdate(String(i));
  });
  await flushChanges();
  expect(api.fsList).toHaveBeenCalledTimes(2);
});


it('ignores cleanup already covered by a snapshot but never compares across Hub restarts', async () => {
  const row = { name: 'new.txt', entry_type: 'file', size: 1, modified: null, denied: false } as const;
  vi.mocked(api.fsList).mockResolvedValueOnce({
    items: [row], next_cursor: null, watermark: { stream: 'old', sequence: 512 },
  });
  render();
  await act(async () => {});
  const [notify] = vi.mocked(useSse).mock.lastCall!;
  const cleanup = (stream: string, sequence: number) => act(() => notify({
    event: 'temp_updated', data: { agent_id: agent.id, operation: 'cleanup', watermark: { stream, sequence } },
  }));
  cleanup('old', 511);
  await flushChanges();
  expect(host.textContent).toContain('new.txt');
  expect(api.fsList).toHaveBeenCalledTimes(1);
  cleanup('new', 1);
  expect(host.textContent).not.toContain('new.txt');
  await flushChanges();
  expect(api.fsList).toHaveBeenCalledTimes(2);
});


it('binds waiting jobs to their original target even when an Agent ID is reused', async () => {
  const first = deferred<api.TempUploadResult>();
  const upload = vi.mocked(api.uploadTempFile).mockReturnValueOnce(first.promise);
  queue.enqueue(agent, [file('active'), file('waiting')]);
  agent.temp_target_id = 'replacement';
  first.resolve({ ok: true, size: 3, name: 'active' });
  await first.promise;
  expect(upload.mock.calls.map(call => call[0].targetId)).toEqual(['original', 'original']);
});

it('cancels old jobs when only the registration changes', () => {
  const upload = vi.mocked(api.uploadTempFile).mockReturnValueOnce(new Promise(() => {}));
  queue.enqueue(agent, [file('active'), file('waiting')]);
  queue.reconcile([{ ...agent, temp_target_id: 'replacement' }]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][3]?.aborted).toBe(true);
});

it('keeps old Hub listings readable but revokes stale actions when an untyped event cannot be refreshed', async () => {
  agent = { ...agent, temp_target_id: undefined };
  vi.mocked(api.fsList).mockResolvedValueOnce({
    items: [{ entry_type: 'file', name: 'gone.txt', size: 3, modified: null, denied: false }], next_cursor: null,
  }).mockRejectedValue({ error: 'agent_overloaded' });
  render([file('not-sent')]);
  await flushChanges();
  const copy = () => host.querySelector('[aria-label="Copy path of gone.txt"]');
  expect(copy()).not.toBeNull();
  expect(clean().disabled).toBe(true);
  expect(api.uploadTempFile).not.toHaveBeenCalled();
  act(() => notifyUpdate());
  expect(copy()).toBeNull();
  await flushChanges();
  expect(host.textContent).toContain('Could not list');
  expect(copy()).toBeNull();
});


it('preserves cleanup ownership across navigation and holds new uploads until it completes', async () => {
  const pending = deferred<api.TempCleanupResult>();
  vi.mocked(api.cleanupTempFolder).mockReturnValueOnce(pending.promise);
  render();
  await act(async () => clean().click());
  act(() => root.render(null));
  render([file('after')]);
  await flushChanges();
  expect(clean().disabled).toBe(true);
  act(() => clean().click());
  expect(api.cleanupTempFolder).toHaveBeenCalledOnce();
  expect(api.uploadTempFile).not.toHaveBeenCalled();
  await act(async () => pending.resolve({ ok: true, removed: 2, freed_bytes: 10 }));
  expect(api.uploadTempFile).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('removed 2 items');
});

it('prevents cleanup during uploads even if triggered outside the button', async () => {
  vi.mocked(api.uploadTempFile).mockReturnValueOnce(deferred<api.TempUploadResult>().promise);
  render([file('first'), file('next')]);
  await flushChanges();
  expect(clean().disabled).toBe(true);
  await act(async () => queue.clean(agent));
  expect(api.cleanupTempFolder).not.toHaveBeenCalled();
});

it('keeps interrupted and unsent file names visible after re-registration', async () => {
  vi.mocked(api.uploadTempFile).mockReturnValueOnce(deferred<api.TempUploadResult>().promise);
  render([file('active'), file('waiting')]);
  await flushChanges();
  agent = { ...agent, temp_target_id: 'new' };
  act(() => queue.reconcile([agent]));
  render();
  await flushChanges();
  expect(uploadText()).toContain('activeStopped');
  expect(uploadText()).toContain('waitingCancelled');
  expect(api.uploadTempFile).toHaveBeenCalledOnce();
});

it('stops only the obsolete destination after a precondition failure', async () => {
  vi.mocked(api.uploadTempFile).mockRejectedValueOnce({ status: 412, error: 'temp_target_changed' });
  queue.enqueue(agent, [file('one'), file('two')]);
  queue.enqueue({ ...agent, id: 'b' }, [file('three')]);
  await flushChanges();
  queue.enqueue(agent, [file('four')]);
  expect(vi.mocked(api.uploadTempFile).mock.calls.map(call => call[1].name)).toEqual(['one', 'three']);
  expect(queue.snapshot().map(row => row.state)).toEqual(['error', 'error', 'done']);
});
