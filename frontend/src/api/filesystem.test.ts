import { afterEach, expect, it, vi } from 'vitest';
import { listDirectory, statPath } from './filesystem';
import { isRetryableError } from './retry';

afterEach(() => vi.unstubAllGlobals());

it.each([200, 503])('rejects overload consistently for HTTP %i', async status => {
  const error = 'agent_overloaded: file I/O queue is full';
  vi.stubGlobal('fetch', async () => Response.json({ items: [], stat: null, error }, { status }));
  for (const read of [listDirectory, statPath]) {
    const result = read('a', 'root', '/');
    await expect(result).rejects.toMatchObject({ error });
    expect(await result.catch(isRetryableError)).toBe(true);
  }
});

it('distinguishes localized missing paths from access failures and missing backends', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ stat: null, error: 'path_not_found: Failed to stat file: 文件不存在' }))
    .mockResolvedValueOnce(Response.json({ stat: null, error: 'permission_denied: Failed to stat file: 无权限' }))
    .mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
  vi.stubGlobal('fetch', fetch);
  await expect(statPath('a', 'root', '/missing')).resolves.toBeNull();
  await expect(statPath('a', 'root', '/private')).rejects.toMatchObject({ retryable: false });
  await expect(statPath('a', 'root', '/gone')).rejects.toMatchObject({ status: 404 });
});

it('uses a fresh read probe only for preview revalidation and rejects a metadata-only reply', async () => {
  const stat = { path: '/report.html', entry_type: 'file', denied: false, modified: 'v1', size: 16 };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ stat }))
    .mockResolvedValueOnce(Response.json({ stat }))
    .mockResolvedValueOnce(Response.json({ stat, read_verified: true }));
  vi.stubGlobal('fetch', fetch);
  await expect(statPath('a', 'root', stat.path)).resolves.toEqual(stat);
  expect(fetch.mock.calls[0][0]).not.toContain('verify_read');
  await expect(statPath('a', 'root', stat.path, undefined, true)).rejects.toMatchObject({ error: 'file_unavailable' });
  await expect(statPath('a', 'root', stat.path, undefined, true)).resolves.toEqual(stat);
  expect(fetch.mock.calls[2][0]).toContain('verify_read=true');
  expect(fetch.mock.calls[2][1].cache).toBe('no-store');
});


it.each(['replacement', undefined])('rejects an unverified Transfer snapshot (%s)', async received => {
  const fetch = vi.fn().mockResolvedValue(Response.json({
    items: [{ name: 'other.txt' }], temp_target_id: received,
  }));
  vi.stubGlobal('fetch', fetch);
  await expect(listDirectory('a', 'temp', '/', 1000, undefined, false, undefined, 'first'))
    .rejects.toMatchObject({ status: 412, error: 'temp_target_changed' });
  expect(fetch.mock.calls[0][0]).toContain('temp_target_id=first');
});
