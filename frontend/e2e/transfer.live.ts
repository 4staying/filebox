import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

async function loopback() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  await once(socket, 'close');
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  return '127.0.0.1:' + address.port;
}

async function stop(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill();
  await done;
}

// Never reuse a developer's Hub, config, data directory or session. Playwright
// owns this run's scratch directory and both children are stopped on failure.
test('two browsers reconcile real uploads and cleanup across an Agent restart', async ({ page, browser }, info) => {
  test.setTimeout(60_000);
  const cwd = info.outputPath('stack');
  await mkdir(cwd, { recursive: true });
  const address = await loopback();
  const origin = 'http://' + address;
  const executable = (name: string) => resolve(process.env.CARGO_TARGET_DIR ?? '../target', 'debug', name);
  const env = { PATH: process.env.PATH, HOME: cwd, NO_PROXY: '127.0.0.1' };
  const hub = spawn(executable('hub'), [], {
    cwd, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...env, FILEBOX_DEV_MODE: '1', FILEBOX_LISTEN_ADDR: address,
      FILEBOX_CONFIG_PATH: resolve(cwd, 'unused.json'), FILEBOX_FRONTEND_DIR: resolve('dist'),
    },
  });
  let log = '';
  hub.stderr.on('data', chunk => { log += String(chunk); });
  const startAgent = () => spawn(executable('agent'), [], {
    cwd, stdio: 'ignore',
    env: {
      ...env, FILEBOX_AGENT_HUB: 'ws://' + address, FILEBOX_ALLOW_INSECURE_HUB: '1',
      FILEBOX_AGENT_CONFIG: resolve(cwd, 'unused.toml'), FILEBOX_AGENT_DATA_DIR: resolve(cwd, 'data'),
      FILEBOX_AGENT_PORT_FORWARD: 'off', FILEBOX_AGENT_NAME: 'isolated-test', FILEBOX_AGENT_TOKEN: 'dev-token',
    },
  });
  const online = (p: Page) => p.getByTitle(/^isolated-test \(Online/);
  let agent: ChildProcess | undefined;
  let observer: Page | undefined;
  try {
    await expect.poll(() => log).toContain('[hub] listening on ' + address);
    execFileSync('curl', ['--noproxy', '*', '--max-time', '5', '-fsS', origin + '/api/health']);
    agent = startAgent();
    await page.goto(origin);
    await page.locator('#fb-username').fill('admin');
    await page.locator('#fb-password').fill('dev-password');
    await page.getByRole('button', { name: 'Continue' }).click({ timeout: 15000 });
    await online(page).click({ timeout: 15000 });
    await page.getByTitle('Transfer', { exact: true }).click();
    await expect(page.getByText('No files yet')).toBeVisible();
    observer = await browser.newPage({ storageState: await page.context().storageState(), serviceWorkers: 'block' });
    await observer.goto(origin);
    const initial = observer.waitForResponse(r => r.url().includes('/api/fs/list?') && r.ok());
    await observer.getByTitle('Transfer', { exact: true }).click();
    const initialResponse = await initial;
    const snapshot = await initialResponse.json();
    expect(snapshot.watermark.stream).toBeTruthy();
    const listing = new URL(initialResponse.url());
    expect(listing.searchParams.get('temp_target_id')).toBeTruthy();
    expect(snapshot.temp_target_id).toBe(listing.searchParams.get('temp_target_id'));
    await expect(observer.getByText('No files yet')).toBeVisible();
    const write = page.waitForRequest(r => r.url().includes('/temp-upload/'));
    await page.locator('input[type=file]').setInputFiles({
      name: 'roundtrip.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture'),
    });
    await expect(observer.getByText('roundtrip.txt', { exact: true })).toBeVisible();
    const original = await write;
    const headers = { 'X-CSRF-Token': (await original.headerValue('x-csrf-token'))! };
    const download = new URL('/api/file/raw', origin);
    for (const key of ['agent_id', 'root', 'temp_target_id']) {
      download.searchParams.set(key, listing.searchParams.get(key)!);
    }
    download.searchParams.set('path', '/roundtrip.txt');
    expect(await (await page.request.get(download.href, { headers })).text()).toBe('fixture');
    // Same login in two contexts. Count the payload once in each direction,
    // excluding the Agent hop, polling, event streams and upload metadata.
    await expect.poll(async () => {
      const activity = await (await page.request.get(origin + '/api/hub/activity', { headers })).json();
      return [activity.sent_24h, activity.received_24h, activity.browsers.length,
        activity.browsers[0]?.tabs, activity.browsers[0]?.sent, activity.browsers[0]?.received];
    }).toEqual([7, 7, 1, 2, 7, 7]);
    await stop(agent);
    await expect(page.getByTitle(/^isolated-test \(Offline/)).toBeVisible({ timeout: 12000 });
    await expect(observer.getByTitle(/^isolated-test \(Offline/)).toBeVisible({ timeout: 12000 });
    agent = startAgent();
    await expect(online(observer)).toBeVisible({ timeout: 12000 });
    await expect(online(page)).toBeVisible();
    await expect(observer.getByText('roundtrip.txt', { exact: true })).toBeVisible();
    // Replay the original identity after re-registration. Neither operation
    // may reach the replacement agent even if the folder path is unchanged.
    expect((await page.request.get(listing.href, { headers })).status()).toBe(412);
    expect((await page.request.get(download.href, { headers })).status()).toBe(412);
    const stale = original.url().split('?')[0];
    const rejectedUpload = await page.request.post(stale + '?name=stale.txt', { headers, data: 'stale' });
    expect(rejectedUpload.status()).toBe(412);
    const rejectedCleanup = await page.request.post(stale.replace('/temp-upload/', '/temp-cleanup/'), { headers });
    expect(rejectedCleanup.status()).toBe(412);
    const legacy = await page.request.post(stale.slice(0, stale.lastIndexOf('/')), { headers, data: 'old' });
    expect(legacy.status()).toBe(428);
    await observer.context().setOffline(true);
    await page.getByLabel('Clean the temp folder').click();
    await expect(page.getByText('No files yet')).toBeVisible();
    await observer.context().setOffline(false);
    await expect(observer.getByText('No files yet')).toBeVisible({ timeout: 12000 });
    await expect(observer.getByText('roundtrip.txt', { exact: true })).toHaveCount(0);

    // Unlike the observer, this tab shares the original browser's cookies.
    const sibling = await page.context().newPage();
    await sibling.goto(origin);
    await expect(online(sibling)).toBeVisible();
    await page.getByTitle('Sign out', { exact: true }).click();
    await expect(page.locator('#fb-username')).toBeVisible();
    await expect(sibling.locator('#fb-username')).toBeVisible();
    await sibling.close();
  } finally {
    await Promise.all([stop(agent), stop(hub), observer?.close()]);
  }
});
