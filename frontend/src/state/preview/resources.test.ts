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

  it('checks the current CSV size before accepting a pending confirmation', async () => {
    stat.mockResolvedValue({ ...meta, size: 3 * 1024 * 1024 });
    show(tab('a', 'a', 'csv'));
    await settle();
    expect(store.get('a').status).toBe('confirm');
    stat.mockResolvedValue({ ...meta, size: 16 * 1024 * 1024, modified: 'M2' });
    store.confirm('a');
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'error', error: 'CSV is too large to preview.' });
    expect(fetchBody).not.toHaveBeenCalled();
  });

  it('limits CSV transfers to the automatic threshold or the explicitly approved size', async () => {
    show(tab('a', 'a', 'csv'));
    await settle();
    expect(fetchBody.mock.calls[0][7]).toBe(2 * 1024 * 1024 - 1);
    const size = 3 * 1024 * 1024;
    stat.mockResolvedValue({ ...meta, size, modified: 'M2' });
    store.refresh('a');
    await settle();
    store.confirm('a');
    await settle();
    expect(fetchBody.mock.calls[1][7]).toBe(size);
  });

  it('keeps an updated PDF confirmation on return and asks again if that version changed', async () => {
    show(tab());
    await settle();
    const large = { ...meta, size: 20 * 1024 * 1024, modified: 'M2' };
    stat.mockResolvedValue(large);
    store.refresh('a');
    await settle();
    expect(store.get('a').status).toBe('confirm');
    store.revalidate(true);
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'confirm', version: 1, data });
    stat.mockResolvedValue({ ...large, modified: 'M3' });
    store.confirm('a');
    await settle();
    expect(store.get('a').status).toBe('confirm');
    expect(fetchBody).toHaveBeenCalledOnce();
    store.confirm('a');
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'ready', version: 2 });
  });

  it.each(['pdf', 'csv'])('verifies standalone %s files independently of Office outputs', async ext => {
    show(tab('a', 'a', ext));
    await settle();
    store.revalidate(true);
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'ready', message: '' });
    stat.mockResolvedValue({ ...meta, modified: null });
    store.revalidate(true);
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'changed', message: 'Could not verify the file version.' });
    stat.mockResolvedValue({ ...meta, modified: 'M2' });
    store.revalidate(true);
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'changed', message: '' });
    expect(fetchBody).toHaveBeenCalledOnce();
  });

  it('distinguishes missing timestamps from definite changes to file size or permissions', async () => {
    stat.mockResolvedValueOnce({ ...meta, modified: null });
    show(tab());
    await settle();
    store.revalidate(true);
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'changed', message: 'Could not verify the file version.' });
    for (const change of [{ size: 17 }, { permissions: '100600' }]) {
      stat.mockResolvedValueOnce({ ...meta, modified: null, ...change });
      store.revalidate(true);
      await settle();
      expect(store.get('a')).toMatchObject({ status: 'changed', message: '' });
    }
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

  it('revalidates only visible versions on replacement and ignores late reads even without an offline poll', async () => {
    const transfer = deferred<typeof body>();
    fetchBody.mockReturnValueOnce(transfer.promise);
    const html = tab('report', 'left', 'html');
    const book = tab('book', 'right', 'ipynb');
    show(book);
    await settle();
    show(html, tab());
    await settle();
    const published = store.get('report').version;
    expect(stat).toHaveBeenCalledTimes(3);
    store.setOffline(false, true);
    expect(fetchBody.mock.calls[0][4].aborted).toBe(true);
    expect(store.active('report', 'left')).toBe(false);
    await settle();
    expect(store.active('report', 'left')).toBe(true);
    expect(store.get('report')).toMatchObject({ status: 'ready', version: published });
    expect(stat).toHaveBeenCalledTimes(5);
    expect(stat.mock.calls.filter(args => args[4]).map(args => args[2])).toEqual(['/report.html']);
    expect(fetchBody).toHaveBeenCalledTimes(2);
    transfer.resolve({ ...body, data: new ArrayBuffer(99) });
    await settle();
    expect(store.get('a').data).toBe(data);
    show(book);
    expect(store.active('book', 'right')).toBe(false);
    await settle();
    expect(stat).toHaveBeenCalledTimes(6);
    expect(stat.mock.calls[5][4]).toBe(true);
    expect(store.get('book')).toMatchObject({ status: 'ready', version: 1 });
  });

  it('keeps a cancelled reconnect check cancelled until Retry and ignores its late success', async () => {
    show(tab());
    await settle();
    const stale = deferred<typeof meta>();
    stat.mockReturnValueOnce(stale.promise);
    store.setOffline(false, true);
    store.cancel('a', 'a');
    expect(stat.mock.calls[1][3]?.aborted).toBe(true);
    stale.resolve(meta);
    store.revalidate();
    store.setOffline(true);
    store.setOffline(false, true);
    await settle();
    expect(stat).toHaveBeenCalledTimes(2);
    expect(store.get('a', 'a')).toMatchObject({ status: 'cancelled', version: 0, data: null });
    store.retry('a', 'a');
    await settle();
    expect(stat).toHaveBeenCalledTimes(3);
    expect(fetchBody.mock.calls[1][3]).toBe(true);
    expect(store.get('a', 'a').status).toBe('ready');
  });

  it('cancelling one copy does not abort the other copy’s permission check or defeat revocation', async () => {
    show(tab(), tab('a', 'right'));
    await settle();
    const check = deferred<typeof meta>();
    stat.mockReturnValueOnce(check.promise);
    store.setOffline(false, true);
    store.cancel('a', 'a');
    expect(store.get('a', 'a').data).toBeNull();
    expect(stat.mock.calls[1][3]?.aborted).toBe(false);
    check.resolve({ ...meta, denied: true });
    await settle();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('a');
    expect(store.get('a', 'right').data).toBeNull();
    expect(store.get('a', 'a').status).toBe('idle');
  });

  it('retires a stale check, even if it finishes with a denial after the new registration', async () => {
    const stale = deferred<typeof meta>();
    stat.mockReturnValueOnce(stale.promise);
    show(tab(), tab('a', 'other'));
    store.setOffline(true);
    expect(stat.mock.calls[0][3]?.aborted).toBe(true);
    store.setOffline(false, true);
    await settle();
    stale.resolve({ ...meta, denied: true });
    await settle();
    expect(revoke).not.toHaveBeenCalled();
    expect(store.get('a')).toMatchObject({ version: 1, status: 'ready', data });
    expect(fetchBody).toHaveBeenCalledOnce();
    stat.mockResolvedValueOnce({ ...meta, denied: true });
    store.setOffline(false, true);
    await settle();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('a');
    expect(store.get('a', 'other').data).toBeNull();
  });

  it('distinguishes an absent registration from a missing file or a path escaping its root', async () => {
    show(tab());
    await settle();
    stat.mockRejectedValueOnce({ status: 404, error: 'backend_offline', retryable: false });
    store.setOffline(false, true);
    await settle();
    expect(store.get('a')).toMatchObject({ version: 1, status: 'error', data });
    stat.mockResolvedValueOnce({ ...meta, permissions: '100600' });
    store.setOffline(false, true);
    await settle();
    expect(fetchBody.mock.calls[1][3]).toBe(true);
    stat.mockRejectedValueOnce({ error: 'Path is outside root: /a.pdf' });
    store.setOffline(false, true);
    await settle();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('a');
    expect(store.get('a').data).toBeNull();
  });

  it('keeps the size gate and never reuses an unverified version or a prior confirmation', async () => {
    const large = { ...meta, size: 4 * 1024 * 1024 };
    stat.mockResolvedValue(large);
    show(tab('a', 'a', 'html'));
    await settle();
    store.confirm('a');
    await settle();
    expect(store.get('a').version).toBe(1);
    stat.mockResolvedValueOnce({ ...large, modified: null });
    store.setOffline(false, true);
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'confirm', version: 0 });
    stat.mockResolvedValueOnce(null);
    store.setOffline(false, true);
    store.confirm('a');
    await settle();
    expect(store.get('a')).toMatchObject({ status: 'error', version: 0, size: null });
  });

  it('rebuilds Office outputs through their source and never checks old conversion paths', async () => {
    const office = tab('office', 'owner', 'docx');
    convert.mockResolvedValue([{ format: 'pdf', cache_key: 'x', label: 'Sheet', size: 16 }]);
    show(office);
    await settle();
    store.mountOutput({ ...office, key: 'pdf', parent: 'office', path: '/old.pdf', threshold: 100, format: 'pdf' });
    await settle();
    stat.mockClear();
    store.setOffline(false, true);
    await settle();
    expect(store.get('pdf').data).toBeNull();
    expect(stat.mock.calls.map(args => args[2])).toEqual(['/office.docx']);
    expect(convert).toHaveBeenCalledTimes(2);
  });

  it.each(['pdf', 'csv'] as const)('rechecks only the source of a loaded Office %s', async format => {
    const office = tab('office', 'owner', format === 'pdf' ? 'docx' : 'xlsx');
    const cache_key = 'a'.repeat(64);
    const path = '/.filebox/office-cache/' + cache_key + '.' + format;
    const output = { ...meta, path, modified: null, permissions: null };
    let source = { ...meta, path: office.path };
    stat.mockImplementation(async (_, __, p) => p === path ? output : source);
    convert.mockResolvedValue([{ format, cache_key, label: 'Preview', size: output.size }]);
    show(office);
    await settle();
    store.mountOutput({ ...office, key: 'output', parent: 'office', path, threshold: 100, format });
    await settle();
    const version = store.get('output').version;
    expect(version).toBeGreaterThan(0);
    show();
    await vi.advanceTimersByTimeAsync(2001);
    show(office);
    await settle();
    expect(store.get('office').status).toBe('ready');
    expect(store.get('output')).toMatchObject({ status: 'ready', version, message: '' });
    expect(stat.mock.calls.map(args => args[2])).toEqual([office.path, path, office.path]);
    store.setOffline(true);
    expect(store.get('office').status).toBe('error');
    expect(store.get('output').status).toBe('ready');
    source = { ...source, modified: 'M2' };
    store.setOffline(false);
    await settle();
    expect(store.get('office')).toMatchObject({ status: 'changed', message: '' });
    expect(store.get('output')).toMatchObject({ status: 'ready', version, message: '' });
    expect(convert).toHaveBeenCalledOnce();
    expect(fetchBody).toHaveBeenCalledOnce();
    store.refresh('office');
    await settle();
    expect(convert).toHaveBeenCalledTimes(2);
    expect(store.get('output').status).toBe('idle');
  });

  it('retains a large worksheet approval only for the same output after eviction', async () => {
    const office = tab('office', 'owner', 'xlsx');
    const path = '/.filebox/office-cache/' + 'b'.repeat(64) + '.csv';
    const sheet = { ...meta, path, modified: null, size: 10 * 1024 * 1024 };
    stat.mockImplementation(async (_, __, p) => p === path ? sheet : meta);
    convert.mockResolvedValue([{ format: 'csv', cache_key: 'b'.repeat(64), label: 'Sheet', size: sheet.size }]);
    fetchBody.mockResolvedValue({ data: null, text: 'x'.repeat(sheet.size), mime: 'text/csv' });
    store.reconcile([office], true);
    await settle();
    const descriptor = { ...office, key: 'sheet', parent: 'office', path, threshold: 2 * 1024 * 1024, format: 'csv' as const };
    const leave = store.mountOutput(descriptor);
    await settle();
    expect(store.get('sheet').status).toBe('confirm');
    store.confirm('sheet');
    await settle();
    leave();
    expect(store.get('sheet').text).toBeNull();
    const leaveAgain = store.mountOutput(descriptor);
    await settle();
    expect(store.get('sheet').status).toBe('ready');
    expect(fetchBody).toHaveBeenCalledTimes(2);
    leaveAgain();
    stat.mockResolvedValueOnce({ ...sheet, size: sheet.size + 1 });
    store.mountOutput(descriptor);
    await settle();
    expect(store.get('sheet').status).toBe('confirm');
    expect(fetchBody).toHaveBeenCalledTimes(2);
  });

  it('checks source access when returning to a cached worksheet within the same tab', async () => {
    const office = tab('office', 'owner', 'xlsx');
    convert.mockResolvedValue([{ format: 'csv', cache_key: 'x', label: 'Sheet', size: 16 }]);
    show(office);
    await settle();
    const descriptor = { ...office, key: 'sheet', parent: 'office', path: '/cache.csv', threshold: 100, format: 'csv' as const };
    const leave = store.mountOutput(descriptor);
    await settle();
    leave();
    await vi.advanceTimersByTimeAsync(2001);
    stat.mockRejectedValueOnce({ error: 'permission_denied' });
    store.mountOutput(descriptor);
    await settle();
    expect(stat.mock.calls.at(-1)?.[2]).toBe(office.path);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('office');
    expect(store.get('sheet').status).toBe('idle');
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
