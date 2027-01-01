import { expect, test } from '@playwright/test';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { liveStack, stop } from './liveStack';

test('preview and web forwarding keep moving while Sessions sockets are paused', async ({ page }, info) => {
  test.setTimeout(75_000);
  const cwd = info.outputPath('stack');
  const dir = resolve(cwd, '.dsh/sessions/project/conversation');
  const root = resolve(cwd, 'files');
  await mkdir(dir, { recursive: true });
  await mkdir(root, { recursive: true });
  const lines = [JSON.stringify({ type: 'session', id: 'sample', cwd: '/workspace/sample' })];
  for (let i = 0; i < 850; i++) {
    const text = i === 0 ? 'Isolation fixture' : 'Message ' + i + ' ' + 'body '.repeat(320);
    lines.push(JSON.stringify({ type: 'user/message', time: 1700000000000 + i, data: { content: [{ type: 'text', text }] } }));
  }
  await writeFile(resolve(dir, 'session.v1.jsonl'), lines.join('\n') + '\n');
  const payload = randomBytes(8 * 1024 * 1024);
  await writeFile(resolve(root, 'fixture.bin'), payload);
  await writeFile(resolve(root, 'note.md'), '# Still connected');
  const local = httpServer((_req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.end(payload);
  });
  local.listen(0, '127.0.0.1');
  await once(local, 'listening');
  const trustedPort = (local.address() as { port: number }).port;
  const { origin, hub, startAgent, address, log } = await liveStack(cwd);
  // Pause only Sessions at a real TCP boundary, without changing host networking.
  const sockets = new Set<Socket>();
  const sessionSockets = new Set<Socket>();
  let hold = true;
  let sessionOpens = 0;
  const proxy = createServer((agentSocket) => {
    const upstream = connect(Number(address.split(':')[1]), '127.0.0.1');
    for (const [socket, peer] of [[agentSocket, upstream], [upstream, agentSocket]]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => { sockets.delete(socket); peer.destroy(); });
    }
    upstream.pipe(agentSocket);
    let header = Buffer.alloc(0);
    const inspect = (chunk: Buffer) => {
      header = Buffer.concat([header, chunk]);
      if (!header.includes('\r\n\r\n')) return;
      agentSocket.off('data', inspect);
      if (/x-filebox-ticket: sm_/i.test(header.toString('latin1'))) {
        sessionOpens++;
        if (hold) agentSocket.pause();
        sessionSockets.add(agentSocket);
        agentSocket.on('close', () => sessionSockets.delete(agentSocket));
      }
      upstream.write(header);
      agentSocket.pipe(upstream);
      if (hold && sessionSockets.has(agentSocket)) agentSocket.pause();
    };
    agentSocket.on('data', inspect);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const hubAddress = '127.0.0.1:' + (proxy.address() as { port: number }).port;
  let agent: ChildProcess | undefined;
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await expect.poll(log).toContain('[hub] listening on ' + address);
    execFileSync('curl', ['--noproxy', '*', '-fsS', origin + '/api/health']);
    agent = startAgent({ hubAddress, trustedPort });
    await page.goto(origin);
    await page.locator('#fb-username').fill('admin');
    await page.locator('#fb-password').fill('dev-password');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByTitle(/^isolated-test \(Online/).click({ timeout: 15000 });
    const csrf = (await page.context().cookies()).find(c => c.name.startsWith('filebox_csrf_'))!;
    const headers = { 'X-CSRF-Token': csrf.value };
    const getAgent = async () => (await (await page.request.get(origin + '/api/agents', { headers })).json())[0];
    const initial = await getAgent();
    const base = origin + '/api/agents/' + initial.id;
    expect((await page.request.post(base + '/roots', { headers, data: { name: 'examples', path: root, enabled: true } })).ok()).toBe(true);
    expect(sessionOpens).toBe(0);
    expect(initial.capabilities.session_scan_tasks).toBe(true);
    const sessions = page.locator('[data-session-manager-host]');
    const listTimeout = page.waitForResponse(r => r.url().endsWith('/session-manager') &&
      r.request().postDataJSON().type === 'list_session_page');
    await page.getByTitle('Sessions', { exact: true }).click();
    // Settings, catalog page and scan status can all be in flight independently.
    await expect.poll(() => sessionSockets.size).toBe(3);
    await expect(sessions.getByRole('status').first()).toBeVisible();
    // Cross the main writer deadline (10 s), heartbeat and catalog deadline (15 s).
    await new Promise(resolve => setTimeout(resolve, 16_000));
    expect((await listTimeout).status()).toBe(504);
    await expect(sessions.getByText('Couldn’t load sessions')).toBeVisible();
    const forward = await page.request.post(base + '/forwards', { headers, data: { port: trustedPort, name: 'isolated' } });
    expect((await forward.json()).state).toBe('applied');
    const [preview, forwarded] = await Promise.all([
      page.request.get(origin + '/api/file/raw?agent_id=' + initial.id + '&root=examples&path=/fixture.bin',
        { headers: { ...headers, Range: 'bytes=524288-1572863' } }),
      page.request.get(origin + '/_fwd/' + initial.id + '/' + trustedPort + '/data', { headers }),
    ]);
    expect(preview.status()).toBe(206);
    expect((await preview.body()).equals(payload.subarray(524288, 1572864))).toBe(true);
    expect(forwarded.status()).toBe(200);
    expect((await forwarded.body()).equals(payload)).toBe(true);
    expect((await getAgent()).registration_id).toBe(initial.registration_id);
    hold = false;
    for (const socket of sessionSockets) socket.resume();
    await sessions.getByRole('button', { name: 'Retry', exact: true }).click();
    await sessions.getByPlaceholder(/Search titles/).fill('Isolation fixture');
    const row = sessions.getByRole('button', { name: 'Isolation fixture', exact: true });
    await row.hover();
    await sessions.getByRole('button', { name: /More actions for Isolation fixture/ }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    const openedBeforeRead = sessionOpens;
    const lastPage = page.waitForResponse(async r => r.url().endsWith('/session-manager') &&
      r.request().postDataJSON().type === 'read_session_transcript_page' && (await r.json()).page?.done);
    await row.click();
    const lastRequest = (await lastPage).request();
    expect(lastRequest.postDataJSON().cursor).toBeGreaterThan(0);
    expect(lastRequest.headers()['x-filebox-registration']).toBe(initial.registration_id);
    const reader = sessions.getByRole('region', { name: 'Conversation content' });
    await expect(reader).toBeVisible();
    expect(sessionOpens).toBe(openedBeforeRead);
    await reader.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => reader.locator('[data-index]').last().getAttribute('data-index').then(Number)).toBeGreaterThan(800);
    expect(await reader.locator('[data-index]').count()).toBeLessThan(80);
    await page.getByTitle('Files', { exact: true }).click();
    await page.getByText('note.md', { exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Still connected' })).toBeVisible();
    await page.getByTitle('Sessions', { exact: true }).click();
    await expect(reader).toBeVisible();
    expect((await getAgent()).registration_id).toBe(initial.registration_id);
    // Break all idle Sessions streams, including replacements after the timeout.
    // A fresh ticket must not replace the main registration.
    const openedBeforeReset = sessionOpens;
    expect(sessionSockets.size).toBeGreaterThan(0);
    for (const socket of sessionSockets) socket.destroy();
    await expect.poll(() => sessionSockets.size).toBe(0);
    const status = await page.request.post(base + '/session-manager', {
      headers, data: { type: 'get_session_index_status' },
    });
    expect((await status.json()).type).toBe('index_status');
    expect(sessionOpens).toBeGreaterThan(openedBeforeReset);
    const again = await page.request.get(origin + '/_fwd/' + initial.id + '/' + trustedPort + '/data', { headers });
    expect((await again.body()).equals(payload)).toBe(true);
    await page.getByTitle('Files', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Still connected' })).toBeVisible();
    expect((await getAgent()).registration_id).toBe(initial.registration_id);
    // On a new registration keep the selection but retire both old caches.
    // Sessions must also work when port forwarding is disabled locally.
    await page.getByTitle('Sessions', { exact: true }).click();
    await expect(reader).toBeVisible();
    await stop(agent);
    await expect(page.getByTitle(/^isolated-test \(Offline/)).toBeVisible({ timeout: 12000 });
    await writeFile(resolve(root, 'note.md'), '# Refreshed preview');
    lines.splice(2);
    lines.push(JSON.stringify({ type: 'user/message', time: 1700000001000,
      data: { content: [{ type: 'text', text: 'Fresh after restart' }] } }));
    await writeFile(resolve(dir, 'session.v1.jsonl'), lines.join('\n') + '\n');
    let failList = true;
    await page.route('**/session-manager', route => {
      if (failList && route.request().postDataJSON().type === 'list_session_page') {
        failList = false;
        return route.fulfill({ status: 503, json: { error: 'agent_busy', message: 'Recovering list' } });
      }
      return route.continue();
    });
    agent = startAgent({ hubAddress });
    await expect(page.getByTitle(/^isolated-test \(Online/)).toBeVisible({ timeout: 15000 });
    const current = await getAgent();
    expect(current.id).toBe(initial.id);
    expect(current.registration_id).not.toBe(initial.registration_id);
    expect(current.capabilities.port_forward).toBe(false);
    const stale = await page.request.post(base + '/session-manager', {
      headers: { ...headers, 'X-Filebox-Registration': initial.registration_id },
      data: { type: 'get_settings' },
    });
    expect(stale.status()).toBe(409);
    // A failed catalog page must not close the reader or block fresh transcript data.
    await expect.poll(() => failList).toBe(false);
    await expect(reader).toContainText('Fresh after restart', { timeout: 10000 });
    await sessions.getByRole('button', { name: 'Back to sessions' }).click();
    await expect(sessions.getByText('Recovering list')).toBeVisible();
    await sessions.getByRole('button', { name: 'Retry', exact: true }).click();
    await row.click();
    await expect(reader).toContainText('Fresh after restart', { timeout: 10000 });
    await page.getByTitle('Files', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Refreshed preview' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await stop(agent);
    await stop(hub);
    for (const socket of sockets) socket.destroy();
    proxy.close();
    local.closeAllConnections();
    local.close();
  }
});
