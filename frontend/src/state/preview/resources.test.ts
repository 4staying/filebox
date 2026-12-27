import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statPath } from '../../api/filesystem';
import { convertOfficePreview, fetchPreviewBody } from '../../api/preview';
import type { PreviewTab } from '../previewTabs';
import { ResourceStore } from './resources';

vi.mock('../../api/filesystem', async importOriginal => ({
  ...(await importOriginal<typeof import('../../api/filesystem')>()), statPath: vi.fn(),
}));
vi.mock('../../api/preview', () => ({
  convertOfficePreview: vi.fn(), fetchPreviewBody: vi.fn(),
}));

const stat = vi.mocked(statPath);
const fetchBody = vi.mocked(fetchPreviewBody);
const convert = vi.mocked(convertOfficePreview);
const meta = { path: '/a.pdf', denied: false, entry_type: 'file' as const, size: 16, modified: 'M1' };
const data = new ArrayBuffer(16);
const body = { data, text: null, mime: 'application/pdf' };

function tab(key = 'a', id = key, ext = 'pdf'): PreviewTab {
  return {
    id, agentId: 'agent', root: 'r', title: key, path: '/' + key + '.' + ext,
    entry: { ...meta, name: key }, temporary: false, resourceKey: key,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { resolve, promise };
}

const revoke = vi.fn();
let store: ResourceStore;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  stat.mockResolvedValue(meta);
  fetchBody.mockResolvedValue(body);
  store = new ResourceStore(revoke);
});
afterEach(() => {
  store.clear();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const show = (...tabs: PreviewTab[]) => store.reconcile(tabs, false);

describe('preview resource leases', () => {
  it('subscribing and background tabs never start a read', () => {
    const unsubscribe = store.subscribe('a', vi.fn());
    show();
    expect(stat).not.toHaveBeenCalled();
    expect(store.get('a').status).toBe('idle');
    unsubscribe();
  });

  it('shares the pending check and body across copies, moves and handoffs', async () => {
    const transfer = deferred<typeof body>();
    fetchBody.mockReturnValueOnce(transfer.promise);
    const a = tab('a', 'left'), b = tab('a', 'right');
    show(a);
    show(a, b);
    await settle();
    show(b);
    show(a);
    expect(stat).toHaveBeenCalledTimes(1);
    expect(fetchBody).toHaveBeenCalledTimes(1);
    expect(fetchBody.mock.calls[0][4].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(8000);
    expect(store.get('a').slow).toBe(true);
    transfer.resolve(body);
    await settle();
    expect(store.get('a').data).toBe(data);
    expect(store.get('a').slow).toBe(false);
    show();
    show(a);
    expect(stat).toHaveBeenCalledTimes(1);
    expect(fetchBody).toHaveBeenCalledTimes(1);
  });

  it('cancels the last reader only, never exposing a late result after reopen', async () => {
    const transfer = deferred<typeof body>();
    fetchBody.mockReturnValueOnce(transfer.promise);
    show(tab(), tab('a', 'other'));
    await settle();
    store.cancel('a', 'a');
    expect(store.get('a', 'a').status).toBe('cancelled');
    expect(store.get('a', 'other').status).toBe('loading');
    expect(fetchBody.mock.calls[0][4].aborted).toBe(false);
    show();
    expect(fetchBody.mock.calls[0][4].aborted).toBe(true);
    store.invalidate('a');
    show(tab('a', 'reopened'));
    await settle();
    transfer.resolve({ ...body, data: new ArrayBuffer(256) });
    await settle();
    expect(store.get('a').data).toBe(data);
  });

  it('cannot abort a shared refresh from one pane and moves both to the new version', async () => {
    show(tab(), tab('a', 'other'));
    await settle();
    const transfer = deferred<typeof body>();
    fetchBody.mockReturnValueOnce(transfer.promise);
    store.refresh('a');
    await settle();
    store.cancel('a', 'a');
    expect(store.get('a', 'a')).toMatchObject({ version: 1, status: 'ready' });
    expect(store.get('a', 'other').status).toBe('loading');
    expect(fetchBody.mock.calls[1][4].aborted).toBe(false);
    transfer.resolve(body);
    await settle();
    expect(store.get('a', 'a').version).toBe(2);
    expect(store.get('a', 'other').version).toBe(2);
  });

  it('rechecks an unconfirmed HTML file without authorizing a session', async () => {
    stat.mockResolvedValue({ ...meta, size: 4 * 1024 * 1024 });
    show(tab('a', 'a', 'html'));
    await settle();
    expect(store.get('a').status).toBe('confirm');
    store.refresh('a');
    expect(store.get('a')).toMatchObject({ version: 0, status: 'checking', size: null });
    await settle();
    expect(store.get('a').status).toBe('confirm');
  });

  it('ignores late stats, progress and body completions after an Agent switch', async () => {
    const oldMeta = deferred<typeof meta>();
    stat.mockReturnValueOnce(oldMeta.promise);
    const oldBody = deferred<typeof body>();
    fetchBody.mockReturnValueOnce(oldBody.promise);
    show(tab(), tab('b'));
    await settle();
    store.clear();
    show(tab());
    await settle();
    oldMeta.resolve(meta);
    fetchBody.mock.calls[0][5](42, 45);
    oldBody.resolve({ ...body, data: new ArrayBuffer(42) });
    await settle();
    expect(store.get('a')).toMatchObject({ received: 0, version: 1 });
    expect(store.get('b').status).toBe('idle');
    expect(fetchBody).toHaveBeenCalledTimes(2);
  });

  it('retains the last published body on ordinary failure, offers reload for changes, and removes missing files', async () => {
    show(tab(), tab('a', 'copy'));
    await settle();
    stat.mockResolvedValue({ ...meta, modified: 'M2' });
    await vi.advanceTimersByTimeAsync(2001);
    store.revalidate();
    await settle();
    expect(store.get('a')).toMatchObject({ version: 1, data, status: 'changed' });
    expect(fetchBody).toHaveBeenCalledTimes(1);
    fetchBody.mockRejectedValueOnce({ error: 'request_stalled' });
    store.refresh('a');
    await settle();
    expect(fetchBody.mock.calls[1][3]).toBe(true);
    expect(store.get('a')).toMatchObject({ version: 1, data, status: 'error' });
    store.refresh('a');
    await settle();
    expect(store.get('a')).toMatchObject({ version: 2, status: 'ready' });
    stat.mockResolvedValue(null);
    store.revalidate(true);
    await settle();
    expect(store.get('a')).toMatchObject({ version: 0, status: 'error', data: null });
    expect(revoke).not.toHaveBeenCalled();
  });

  it.each(['denied', 'permission_denied: blocked', 'root_unavailable', 'path_denied'])(
    'revokes cached data and delegates history cleanup for %s', async error => {
      show(tab());
      await settle();
      stat.mockRejectedValueOnce({ error });
      store.refresh('a');
      await settle();
      expect(revoke).toHaveBeenCalledExactlyOnceWith('a');
      expect(store.get('a').status).toBe('idle');
    },
  );

  it('never reads a denied file or a download-only binary', async () => {
    stat.mockResolvedValue({ ...meta, denied: true });
    show(tab(), tab('b', 'b', 'zip'));
    await settle();
    expect(revoke).toHaveBeenCalledWith('a');
    expect(fetchBody).not.toHaveBeenCalled();
    expect(stat).toHaveBeenCalledTimes(1);
  });

  it('binds size confirmations to the metadata version, including after eviction', async () => {
    const large = { ...meta, size: 24 * 1024 * 1024 };
    stat.mockResolvedValue(large);
    show(tab(), tab('a', 'copy'));
    await settle();
    expect(store.get('a').status).toBe('confirm');
    expect(fetchBody).not.toHaveBeenCalled();
    store.confirm('a');
    await settle();
    expect(fetchBody).toHaveBeenCalledTimes(1);
    store.setCacheEnabled(false);
    show();
    expect(store.get('a').data).toBeNull();
    show(tab());
    await settle();
    expect(fetchBody).toHaveBeenCalledTimes(2);
    stat.mockResolvedValue({ ...large, modified: 'M2' });
    store.refresh('a');
    await settle();
    expect(store.get('a').status).toBe('confirm');
    expect(fetchBody).toHaveBeenCalledTimes(2);
  });

  it('bounds narrow loads and retains the most recent of equally used files', async () => {
    const transfer = deferred<typeof body>();
    fetchBody.mockReturnValueOnce(transfer.promise);
    const large = { ...body, data: new ArrayBuffer(9 * 1024 * 1024) };
    fetchBody.mockResolvedValue(large);
    store.reconcile([tab(), tab('b')], true);
    await settle();
    expect(stat).toHaveBeenCalledTimes(1);
    transfer.resolve(large);
    await settle();
    expect(fetchBody).toHaveBeenCalledTimes(2);
    store.reconcile([], true);
    expect(store.get('a').data).toBeNull();
    expect(store.get('b').data).toBe(large.data);
    store.setCacheEnabled(false);
    expect(store.get('b').data).toBeNull();
  });

  it('favors repeated returns under pressure but lets older files age out', async () => {
    const large = { ...body, data: new ArrayBuffer(9 * 1024 * 1024) };
    fetchBody.mockResolvedValue(large);
    for (let i = 0; i < 10; i++) {
      store.reconcile([tab()], true);
      await settle();
      store.reconcile([], true);
    }
    expect(fetchBody).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 10; i++) {
      store.reconcile([tab('new-' + i)], true);
      await settle();
      expect(store.get('new-' + i).data).toBe(large.data);
      store.reconcile([], true);
      if (i === 0) {
        expect(store.get('a').data).toBe(large.data);
        expect(store.get('new-0').data).toBeNull();
      }
    }
    expect(store.get('a').data).toBeNull();
    expect(store.get('new-9').data).toBe(large.data);
  });

  it('does not let an oversized inactive file displace reusable cached data', async () => {
    const tooBig = { ...body, data: new ArrayBuffer(17 * 1024 * 1024) };
    fetchBody.mockResolvedValueOnce(body).mockResolvedValueOnce(tooBig);
    store.reconcile([tab()], true);
    await settle();
    store.reconcile([tab('b')], true);
    await settle();
    expect(store.get('b').data).toBe(tooBig.data);
    store.reconcile([], true);
    expect(store.get('a').data).toBe(data);
    expect(store.get('b').data).toBeNull();
  });

  it('counts the Office manifest with its derived document before admitting it to the cache', async () => {
    const office = tab('office', 'owner', 'docx');
    const outputs = [{ format: 'pdf' as const, cache_key: 'x', label: 'Document', size: 16 }];
    convert.mockResolvedValue(outputs);
    fetchBody.mockResolvedValueOnce(body).mockResolvedValueOnce({ ...body, data: new ArrayBuffer(16 * 1024 * 1024) });
    store.reconcile([tab()], true);
    await settle();
    store.reconcile([office], true);
    await settle();
    store.mountOutput({ ...office, key: 'output', parent: 'office', path: '/cache.pdf', threshold: 100, format: 'pdf' });
    await settle();
    expect(store.get('output').data?.byteLength).toBe(16 * 1024 * 1024);
    store.reconcile([], true);
    expect(store.get('output').data).toBeNull();
    expect(store.get('office').outputs).toBe(outputs);
    expect(store.get('a').data).toBe(data);
    store.setCacheEnabled(false);
    expect(store.get('office').outputs).toBeNull();
  });

  it('keeps sandbox metadata when disabling the cache and never fetches HTML or notebook source', async () => {
    show(tab('a', 'a', 'html'), tab('b', 'b', 'ipynb'));
    await settle();
    store.setCacheEnabled(false);
    show();
    expect(store.get('a').status).toBe('ready');
    expect(store.get('b').status).toBe('ready');
    expect(fetchBody).not.toHaveBeenCalled();
  });

  it('rechecks visible files when back online and never retains an incomplete read', async () => {
    const transfer = deferred<typeof body>();
    fetchBody.mockResolvedValueOnce(body).mockReturnValueOnce(transfer.promise);
    show(tab(), tab('b'));
    await settle();
    store.setOffline(true);
    expect(fetchBody.mock.calls[1][4].aborted).toBe(true);
    expect(store.get('a').data).toBe(data);
    expect(store.get('b').data).toBeNull();
    show(tab());
    store.setOffline(false);
    await settle();
    expect(stat).toHaveBeenCalledTimes(3);
    expect(fetchBody).toHaveBeenCalledTimes(2);
    expect(store.get('a').status).toBe('ready');
  });

  it('shares one Office conversion, then fetches derived output only for the appropriate views', async () => {
    const outputs = [{ format: 'pdf' as const, cache_key: 'x', label: 'Document', size: 16 }];
    convert.mockResolvedValue(outputs);
    const a = tab('a', 'one', 'docx'), b = tab('a', 'two', 'docx');
    store.reconcile([a, b], false, false);
    await settle();
    expect(convert).not.toHaveBeenCalled();
    show(a, b);
    await settle();
    expect(convert).toHaveBeenCalledTimes(1);
    const descriptor = { key: 'pdf', parent: 'a', path: '/cache.pdf', threshold: 100, format: 'pdf' as const };
    const detach = store.mountOutput({ ...a, ...descriptor });
    store.mountOutput({ ...b, ...descriptor });
    detach();
    await settle();
    expect(fetchBody).toHaveBeenCalledTimes(1);
    show(a);
    await vi.advanceTimersByTimeAsync(3000);
    store.revalidate();
    await settle();
    expect(stat).toHaveBeenCalledTimes(3);
    store.invalidate('a');
    expect(store.get('pdf').data).toBeNull();
  });
});
