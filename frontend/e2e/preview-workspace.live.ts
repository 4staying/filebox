import { expect, test } from '@playwright/test';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { liveStack, stop } from './liveStack';

test('production viewers share a read, restore within one login and revalidate on a real Agent restart', async ({ page }, info) => {
  test.setTimeout(90_000);
  const cwd = info.outputPath('stack');
  const folder = resolve(cwd, 'fixtures');
  await mkdir(folder, { recursive: true });
  const source = resolve(folder, 'notes.md');
  const report = resolve(folder, 'report.html');
  const protectedNote = resolve(folder, 'protected.md');
  await writeFile(report, '<input aria-label="Note"><div style="height:4000px"></div>');
  await writeFile(protectedNote, '# Protected note');
  const document = '# First version\n\n' + 'A paragraph of test data.\n\n'.repeat(160);
  await writeFile(source, document);
  const soffice = process.env.FILEBOX_TEST_SOFFICE;
  if (soffice) {
    const csv = resolve(cwd, 'values.csv');
    await writeFile(csv, 'Key,Value\nReadout,123\n');
    execFileSync(soffice, [
      '-env:UserInstallation=' + pathToFileURL(resolve(cwd, 'office-profile')).href,
      '--headless', '--convert-to', 'ods', '--outdir', folder, csv,
    ], { cwd, timeout: 20000, env: { PATH: process.env.PATH, HOME: cwd } });
  }
  const { origin, address, log, hub, startAgent } = await liveStack(cwd, soffice);
  let agent: ChildProcess | undefined;
  try {
    await expect.poll(log).toContain('[hub] listening on ' + address);
    execFileSync('curl', ['--noproxy', '*', '--max-time', '5', '-fsS', origin + '/api/health']);
    agent = startAgent();
    await page.setViewportSize({ width: 1640, height: 900 });
    await page.goto(origin);
    await page.locator('#fb-username').fill('admin');
    await page.locator('#fb-password').fill('dev-password');
    await page.getByRole('button', { name: 'Continue' }).click({ timeout: 15000 });
    const online = page.getByTitle(/^isolated-test \(Online/);
    await online.click({ timeout: 15000 });
    await page.getByTitle('Settings', { exact: true }).click();
    await page.getByPlaceholder('e.g. projects').fill('examples');
    await page.getByPlaceholder('~/work/data or /abs/path').fill(folder);
    await page.getByRole('button', { name: 'Add root', exact: true }).click();
    await expect(page.getByLabel('Disable examples')).toBeVisible();
    await page.getByTitle('Files', { exact: true }).click();
    let reads = 0;
    let stats = 0;
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.searchParams.get('path') !== '/notes.md') return;
      if (url.pathname === '/api/fs/stat') stats++;
      if (url.pathname === '/api/file/raw') reads++;
    });
    const raw = page.waitForResponse(res => res.url().includes('/api/file/raw?'));
    await page.getByText('notes.md', { exact: true }).first().click();
    const initial = await raw;
    expect(initial.status()).toBe(200);
    expect((await initial.body()).length).toBe(Buffer.byteLength(document));
    const headings = page.getByRole('heading', { name: 'First version' });
    await expect(headings).toHaveCount(1);
    const actions = page.getByLabel('Tab actions for notes.md');
    await actions.click();
    await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
    await expect(headings).toHaveCount(2);
    expect({ stats, reads }).toEqual({ stats: 1, reads: 1 });

    const markdown = page.locator('.markdown');
    await markdown.first().evaluate(el => { el.parentElement!.scrollTop = 1753; });
    await markdown.last().evaluate(el => { el.parentElement!.scrollTop = 900; });
    await actions.last().click();
    await page.getByRole('menuitem', { name: 'Preview options' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Restore after reload' }).click();
    await page.reload();
    await expect(headings).toHaveCount(2);
    const positions = () => markdown.evaluateAll(nodes => nodes.map(el => el.parentElement!.scrollTop));
    await expect.poll(positions).toEqual([1753, 900]);
    expect(reads).toBe(2);

    // Probe HTTP validation separately from application memory hits. Fetch
    // APIs normally combine the cached body and a 304 into a synthetic 200.
    const conditional = await page.request.get(initial.url(), { headers: {
      'if-none-match': initial.headers().etag,
      'x-csrf-token': initial.request().headers()['x-csrf-token'],
    } });
    expect(conditional.status()).toBe(304);
    expect((await conditional.body()).length).toBe(0);
    const forced = page.waitForResponse(res => res.url() === initial.url());
    await page.getByTitle('Refresh preview').first().click();
    const response = await forced;
    expect(response.request().headers()['if-none-match']).toBeUndefined();
    expect((await response.body()).length).toBe(Buffer.byteLength(document));
    await expect.poll(positions).toEqual([1753, 900]);
    expect(reads).toBe(3);

    await stop(agent);
    await expect(page.getByTitle(/^isolated-test \(Offline/)).toBeVisible({ timeout: 12000 });
    await expect(headings).toHaveCount(2);
    await writeFile(source, document.replace('First version', 'Second version'));
    agent = startAgent();
    await expect(online).toBeVisible({ timeout: 12000 });
    await expect(page.getByRole('heading', { name: 'Second version' })).toHaveCount(2, { timeout: 12000 });
    await expect.poll(positions).toEqual([1753, 900]);
    await unlink(source);
    await page.getByTitle('Refresh preview').first().click();
    await expect(headings).toHaveCount(0);
    await expect(page.getByText('The file is no longer available.')).toHaveCount(2);
    // Keep the actual opaque sandbox (including state which the parent
    // cannot read) across a new registration with the same Agent and root.
    await page.getByText('report.html', { exact: true }).first().click();
    const frame = page.locator('iframe[title="HTML Preview"]');
    const note = frame.contentFrame().getByLabel('Note');
    await note.fill('Still reading');
    await note.evaluate(el => el.ownerDocument.defaultView!.scrollTo(0, 600));
    const original = await frame.elementHandle();
    await stop(agent);
    await expect(page.getByTitle(/^isolated-test \(Offline/)).toBeVisible({ timeout: 12000 });
    await expect(note).toHaveValue('Still reading');
    const check = page.waitForResponse(res => {
      const url = new URL(res.url());
      return url.pathname === '/api/fs/stat' && url.searchParams.get('path') === '/report.html';
    });
    agent = startAgent();
    await expect(online).toBeVisible({ timeout: 12000 });
    expect((await check).ok()).toBe(true);
    await expect(note).toHaveValue('Still reading');
    expect(await frame.evaluate((el, before) => el === before, original)).toBe(true);
    expect(await note.evaluate(el => el.ownerDocument.defaultView!.scrollY)).toBe(600);
    // On macOS ACL denial leaves size, mtime and Unix mode unchanged.
    // On Linux exercise the same Agent open failure with mode bits.
    if (process.platform === 'darwin' || (process.platform === 'linux' && process.getuid?.() !== 0)) {
      await page.getByLabel('Tab actions for report.html').click();
      await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
      await expect(frame).toHaveCount(2);
      await page.getByText('protected.md', { exact: true }).first().click();
      const protectedHeading = page.getByRole('heading', { name: 'Protected note' });
      await expect(protectedHeading).toBeVisible();
      await expect(page.locator('[data-preview-body]:not([inert]) iframe[title="HTML Preview"]')).toHaveCount(1);
      await stop(agent);
      await expect(page.getByTitle(/^isolated-test \(Offline/)).toBeVisible({ timeout: 12000 });
      const files = [report, protectedNote];
      const acl = process.platform === 'darwin';
      try {
        const deny = acl ? ['+a', execFileSync('id', ['-un'], { encoding: 'utf8' }).trim() + ' deny read'] : ['000'];
        execFileSync('chmod', [...deny, ...files]);
        agent = startAgent();
        await expect(online).toBeVisible({ timeout: 12000 });
        await expect(frame).toHaveCount(0);
        await expect(protectedHeading).toHaveCount(0);
        await expect(page.getByRole('tab', { name: /report\.html|protected\.md/ })).toHaveCount(0);
      } finally {
        execFileSync('chmod', [acl ? '-N' : '600', ...files]);
      }
    }
    if (soffice) {
      let conversions = 0;
      let sheetReads = 0;
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/office-convert')) conversions++;
        if (url.pathname === '/api/file/raw') sheetReads++;
      });
      await page.getByText('values.ods', { exact: true }).first().click();
      const readout = page.getByRole('cell', { name: 'Readout', exact: true });
      await expect(readout).toHaveCount(1, { timeout: 20000 });
      await page.getByLabel('Tab actions for values.ods').click();
      await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
      await expect(readout).toHaveCount(2);
      expect({ conversions, sheetReads }).toEqual({ conversions: 1, sheetReads: 1 });
    }
    await page.getByTitle('Sign out', { exact: true }).click();
    await expect(page.locator('#fb-username')).toBeVisible();
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('filebox.preview.')))).toEqual([]);
  } finally {
    await Promise.all([stop(agent), stop(hub)]);
  }
});
