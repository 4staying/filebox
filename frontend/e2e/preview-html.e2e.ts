import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 900 } });

async function mockHub(page: Page, office = true) {
  const counts = { registration: 1, sessions: 0, documents: 0, conversions: 0, raw: 0, stats: 0 };
  const items = ['report.html', 'book.xlsx', 'info.md', 'analysis.ipynb'].map(name => ({
    name, entry_type: 'file', size: 16, modified: '2026-09-01T10:20:42Z', denied: false,
  }));
  const sheets = ['January', 'February'].map((label, n) => ({
    label, cache_key: String(n + 1).repeat(64), size: 16, format: 'csv',
  }));
  await page.addInitScript(() => localStorage.setItem('filebox.lastAgent', 'a'));
  await page.route('/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.searchParams.get('path');
    switch (url.pathname) {
      case '/api/health':
        return route.fulfill({ json: { hub: { cookie_suffix: '12345678' } } });
      case '/api/agents':
        return route.fulfill({ json: [{
          id: 'a', name: 'Test', registration_id: String(counts.registration), status: 'online', collections: [], rtt_ms: null,
          capabilities: { office_pdf_preview: office },
          roots: [{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }],
        }] });
      case '/api/access-tokens':
        return route.fulfill({ json: { token: 'test', expires_in_sec: 1800 } });
      case '/api/events':
        await page.waitForEvent('close', { timeout: 0 });
        return;
      case '/api/fs/list':
        return route.fulfill({ json: { items, next_cursor: null } });
      case '/api/fs/stat': {
        counts.stats++;
        const output = path?.startsWith('/.filebox/office-cache/');
        return route.fulfill({ json: {
          stat: { ...items[0], path, ...(output ? { modified: null, permissions: null } : {}) },
          read_verified: url.searchParams.get('verify_read') === 'true',
        } });
      }
      case '/api/preview/sessions':
        counts.sessions++;
        return route.fulfill({ json: {
          base_url: '/api/test-document', document_url: '/api/test-document?session=' + counts.sessions, expires_in_sec: 60,
        } });
      case '/api/test-document':
        counts.documents++;
        return route.fulfill({ contentType: 'text/html',
          body: '<script>parent.postMessage("filebox-preview-document", location.origin)</script><input aria-label="Note">' });
      case '/api/agents/a/office-convert':
        counts.conversions++;
        return route.fulfill({ json: { outputs: sheets } });
      case '/api/file/raw': {
        counts.raw++;
        const sheet = sheets.find(s => path?.includes(s.cache_key));
        return route.fulfill({ contentType: 'text/plain', body: sheet ? 'Month,Value\n' + sheet.label + ',13' : '# Hello' });
      }
      default: return route.abort();
    }
  });
  await page.goto('/');
  return counts;
}

async function pollAgents(page: Page) {
  const snapshot = page.waitForResponse('/api/agents');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await snapshot;
}

async function registerAgain(page: Page, counts: { registration: number }) {
  counts.registration++;
  await pollAgents(page);
}

test('moving and parking a sandbox keeps the original iframe and its browsing context', async ({ page }) => {
  const counts = await mockHub(page);
  await page.getByText('report.html', { exact: true }).first().click();
  const frame = page.locator('iframe[title="HTML Preview"]');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
  const note = frame.contentFrame().getByLabel('Note');
  await note.fill('Only in this frame');
  const original = await frame.elementHandle();
  await page.getByLabel('Tab actions for report.html').click();
  await page.getByRole('menuitem', { name: 'Hide previews' }).click();
  await expect(page.locator('[data-preview-pane]')).toHaveCount(0);
  const resume = page.getByRole('button', { name: 'Show previews (1)' });
  await resume.click();
  await expect(note).toHaveValue('Only in this frame');
  await page.setViewportSize({ width: 390, height: 840 });
  await page.getByTitle('Back to files').click();
  await expect(resume).toBeVisible();
  await expect(page.locator('[inert][aria-hidden="true"] iframe')).toHaveCount(1);
  await resume.click();
  await expect(note).toHaveValue('Only in this frame');
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.getByText('info.md', { exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Hello' })).toBeVisible();
  await expect(page.locator('[inert][aria-hidden="true"] iframe')).toHaveCount(1);
  await page.getByRole('tab', { name: /report.html/ }).click();
  await page.getByLabel('Tab actions for report.html').click();
  await page.getByRole('menuitem', { name: 'Move to other pane' }).click();
  const divider = page.getByRole('separator', { name: 'Resize preview panes' });
  await expect(divider).toBeVisible();
  const start = (await divider.boundingBox())!;
  const target = (await frame.boundingBox())!;
  await page.mouse.move(start.x + 2, target.y + 100);
  await page.mouse.down();
  await page.mouse.move(target.x + 55, target.y + 100, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await divider.boundingBox())!.x).toBeGreaterThan(start.x + 20);
  await expect(note).toHaveValue('Only in this frame');
  expect(await frame.evaluate((node, prior) => node === prior, original)).toBe(true);
  expect(counts.sessions).toBe(1);
  expect(counts.documents).toBe(1);
  await page.getByLabel('Tab actions for report.html').click();
  await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
  await expect(frame).toHaveCount(2);
  await expect.poll(() => counts.documents).toBe(2);
  const values = await Promise.all([0, 1].map(i => frame.nth(i).contentFrame().getByLabel('Note').inputValue()));
  expect(values.sort()).toEqual(['', 'Only in this frame']);
  expect(counts.sessions).toBe(2);
});

test('notebook previews use a sandbox session instead of retrieving executable source', async ({ page }) => {
  const counts = await mockHub(page);
  await page.getByText('analysis.ipynb', { exact: true }).first().click();
  await expect(page.locator('iframe[title="HTML Preview"]')).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
  expect(counts.sessions).toBe(1);
  expect(counts.raw).toBe(0);
});

test('Office views share conversion and worksheet bytes and remember distinct sheet choices', async ({ page }) => {
  await page.clock.install();
  const counts = await mockHub(page);
  await page.getByText('book.xlsx', { exact: true }).first().click();
  await expect(page.getByRole('cell', { name: 'January' })).toBeVisible();
  await page.getByLabel('Tab actions for book.xlsx').click();
  await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
  await expect(page.getByRole('cell', { name: 'January' })).toHaveCount(2);
  expect(counts.conversions).toBe(1);
  expect(counts.raw).toBe(1);
  await page.getByLabel('Worksheet').last().selectOption({ label: 'February' });
  await expect(page.getByRole('cell', { name: 'January' })).toHaveCount(1);
  await expect(page.getByRole('cell', { name: 'February' })).toHaveCount(1);
  expect(counts.raw).toBe(2);
  const second = page.locator('[data-preview-pane="right"]');
  const worksheet = await second.getByLabel('Worksheet').elementHandle();
  await page.getByText('info.md', { exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Hello' })).toBeVisible();
  await expect(page.locator('[data-preview-body][inert]')).toHaveCount(1);
  await page.clock.fastForward(2100);
  const before = counts.stats;
  const checked = page.waitForResponse(res => {
    const url = new URL(res.url());
    return url.pathname === '/api/fs/stat' && url.searchParams.get('path') === '/book.xlsx';
  });
  await page.getByRole('tab', { name: /book.xlsx/ }).last().click();
  await checked;
  await expect(page.getByRole('cell', { name: 'February' })).toHaveCount(1);
  expect(await second.getByLabel('Worksheet').evaluate((node, previous) => node === previous, worksheet)).toBe(true);
  await expect(page.getByText('Could not verify the file version.')).toHaveCount(0);
  expect(counts.stats).toBe(before + 1);
  expect(counts.raw).toBe(3);
  expect(counts.conversions).toBe(1);
});

test('without Office capability only the original file download is offered', async ({ page }) => {
  const counts = await mockHub(page, false);
  await page.getByText('book.xlsx', { exact: true }).first().click();
  await expect(page.getByText('Preview not available on this agent')).toBeVisible();
  expect(counts.conversions).toBe(0);
  expect(counts.raw).toBe(0);
});

test('an expired iframe refreshes only on demand, without exposing tokenized addresses', async ({ page }) => {
  const counts = await mockHub(page);
  await page.clock.install();
  await page.getByText('report.html', { exact: true }).first().click();
  const frame = page.frameLocator('iframe[title="HTML Preview"]');
  await frame.getByLabel('Note').fill('Before expiry');
  await page.clock.fastForward(61000);
  await expect(page.getByText(/Preview expired/)).toBeVisible();
  await expect(frame.getByLabel('Note')).toHaveValue('Before expiry');
  expect(counts.sessions).toBe(1);
  await page.getByRole('button', { name: 'Reload preview' }).click();
  await expect.poll(() => counts.sessions).toBe(2);
  await expect(frame.getByLabel('Note')).toHaveValue('');
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('/api/test-document');
});

test('a denied recheck retracts every copy and session, while a temporary failure preserves the old frame', async ({ page }) => {
  const counts = await mockHub(page);
  await page.getByText('report.html', { exact: true }).first().click();
  await page.getByLabel('Tab actions for report.html').click();
  await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
  const frames = page.locator('iframe[title="HTML Preview"]');
  await expect(frames).toHaveCount(2);
  await page.route('/api/fs/stat?*', route => route.fulfill({ status: 500, json: { error: 'path_lookup_failed' } }));
  await page.getByLabel('Refresh preview of report.html').first().click();
  await expect(page.getByRole('status').filter({ hasText: 'could not check the path' })).toHaveCount(2);
  await expect(frames).toHaveCount(2);
  await page.route('/api/fs/stat?*', route => route.fulfill({ json: { error: 'permission_denied' } }));
  await page.getByRole('button', { name: 'Retry' }).first().click();
  await expect(frames).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /report.html/ })).toHaveCount(0);
  await expect(page.getByText('Reopen closed tab')).toHaveCount(0);
  expect(counts.sessions).toBe(2);
});

test('a converted worksheet keeps its own reading position when the source reorders sheets', async ({ page }) => {
  await mockHub(page);
  const sheets = ['January', 'February'].map((label, index) => ({
    label, cache_key: String(index + 1).repeat(64), size: 1600, format: 'csv',
  }));
  let order = sheets;
  await page.route('/api/agents/a/office-convert', route => route.fulfill({ json: { outputs: order } }));
  await page.route('/api/file/raw?*', route => route.fulfill({
    contentType: 'text/plain',
    body: 'Date,Reading\n' + Array.from({ length: 120 }, (_, row) => row + ',123.4').join('\n'),
  }));
  await page.getByText('book.xlsx', { exact: true }).first().click();
  const selector = page.getByLabel('Worksheet');
  await selector.selectOption({ label: 'February' });
  await page.getByRole('button', { name: 'Raw', exact: true }).click();
  await page.locator('pre').evaluate(el => { el.scrollTop = 725; });
  order = [...sheets].reverse();
  await page.getByLabel('Refresh preview of book.xlsx').click();
  await expect(selector).toHaveValue('0');
  await expect(page.getByRole('button', { name: 'Table', exact: true })).toBeVisible();
  await expect.poll(() => page.locator('pre').evaluate(el => el.scrollTop)).toBe(725);
  await selector.selectOption({ label: 'January' });
  await expect(page.getByRole('button', { name: 'Raw', exact: true })).toBeVisible();
});

for (const name of ['report.html', 'analysis.ipynb']) {
  test(name + ' survives a fast registration change, but not loss of access', async ({ page }) => {
    const counts = await mockHub(page);
    await page.getByText(name, { exact: true }).first().click();
    const frame = page.locator('iframe[title="HTML Preview"]');
    const note = frame.contentFrame().getByLabel('Note');
    await note.fill('Keep this frame');
    const original = await frame.elementHandle();
    // No offline health snapshot between registrations. Do not trust the
    // 2-second freshness window, even when two panes share the same file.
    await page.getByLabel('Tab actions for ' + name).click();
    await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
    await expect(frame).toHaveCount(2);
    await expect(frame.nth(1).contentFrame().getByLabel('Note')).toBeVisible();
    const before = { ...counts };
    await registerAgain(page, counts);
    await expect.poll(() => counts.stats).toBe(before.stats + 1);
    await expect(frame.first().contentFrame().getByLabel('Note')).toHaveValue('Keep this frame');
    expect(await frame.first().evaluate((el, prior) => el === prior, original)).toBe(true);
    expect(counts.sessions).toBe(before.sessions);
    expect(counts.documents).toBe(before.documents);
    await page.route('/api/fs/stat?*', route => route.fulfill({ json: { error: 'permission_denied' } }));
    await registerAgain(page, counts);
    await expect(frame).toHaveCount(0);
    await expect(page.getByRole('tab', { name: new RegExp(name) })).toHaveCount(0);
    expect(counts.sessions).toBe(before.sessions);
  });
}

for (const phase of ['session', 'document']) {
  test('restarts an interrupted ' + phase + ' only after checking the new registration', async ({ page }) => {
    const counts = await mockHub(page);
    const target = phase === 'session' ? '/api/preview/sessions' : '/api/test-document?*';
    let resume!: () => void;
    const stalled = new Promise<void>(resolve => { resume = resolve; });
    const pending = page.waitForRequest(target);
    await page.route(target, async route => {
      await stalled;
      await route.abort();
    }, { times: 1 });
    await page.getByText('report.html', { exact: true }).first().click();
    await pending;
    let allow!: () => void;
    const check = new Promise<void>(resolve => { allow = resolve; });
    const checking = page.waitForRequest('/api/fs/stat?*');
    await page.route('/api/fs/stat?*', async route => { await check; await route.fallback(); }, { times: 1 });
    await registerAgain(page, counts);
    await checking;
    await expect(page.getByText('Checking for changes…')).toBeVisible();
    expect(counts.sessions).toBe(phase === 'session' ? 0 : 1);
    expect(counts.documents).toBe(0);
    allow();
    const note = page.frameLocator('iframe[title="HTML Preview"]').getByLabel('Note');
    await note.fill('Recovered');
    resume();
    await expect(note).toHaveValue('Recovered');
    await expect(page.getByText('Checking for changes…')).toHaveCount(0);
    expect(counts.documents).toBe(1);
  });
}

test('a slow document and a concurrent metadata check finish without restarting either request', async ({ page }) => {
  const counts = await mockHub(page);
  await page.clock.install();
  let release!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const navigation = page.waitForRequest('/api/test-document?*');
  await page.route('/api/test-document?*', async route => { await stalled; await route.fallback(); }, { times: 1 });
  await page.getByText('report.html', { exact: true }).first().click();
  await navigation;
  await page.clock.fastForward(8500);
  const slow = page.getByText(/Still loading preview/);
  await expect(slow).toBeVisible();
  const checking = page.waitForRequest('/api/fs/stat?*');
  await page.route('/api/fs/stat?*', async route => { await stalled; await route.fallback(); }, { times: 1 });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await checking;
  await expect(page.getByText('Checking for changes…')).toBeVisible();
  await expect(slow).toBeVisible();
  release();
  await expect(page.frameLocator('iframe').getByLabel('Note')).toBeVisible();
  await expect(slow).toHaveCount(0);
  await expect(page.getByText('Checking for changes…')).toHaveCount(0);
  expect(counts).toMatchObject({ sessions: 1, documents: 1, stats: 2 });
});

test('cancelling the reconnect check of an unfinished document leaves an explicit retry', async ({ page }) => {
  const counts = await mockHub(page);
  const navigation = page.waitForRequest('/api/test-document?*');
  await page.route('/api/test-document?*', async () => { await page.waitForEvent('close', { timeout: 0 }); }, { times: 1 });
  await page.getByText('report.html', { exact: true }).first().click();
  await navigation;
  await page.route('/api/fs/stat?*', async () => { await page.waitForEvent('close', { timeout: 0 }); }, { times: 1 });
  await registerAgain(page, counts);
  await page.getByRole('status').filter({ hasText: 'Checking for changes' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Refresh cancelled.')).toBeVisible();
  const poll = page.waitForResponse('/api/agents');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await poll;
  await registerAgain(page, counts);
  await expect(page.getByText('Refresh cancelled.')).toBeVisible();
  expect(counts.stats).toBe(1);
  expect(counts.sessions).toBe(1);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.frameLocator('iframe').getByLabel('Note')).toBeVisible();
  expect(counts).toMatchObject({ sessions: 2, documents: 1, stats: 2 });
});

test('a 503 iframe load is not a completed document when the Agent reconnects', async ({ page }) => {
  const counts = await mockHub(page);
  await page.route('/api/test-document?*', route => route.fulfill({
    status: 503, json: { error: 'file_stat_error', retryable: true },
    headers: { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
  }), { times: 1 });
  await page.getByText('report.html', { exact: true }).first().click();
  await expect(page.getByTitle('Reload preview', { exact: true })).toBeVisible();
  await expect(page.getByText('Loading preview…', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('Reload to retry');
  // A different window must not be able to mark this frame as successful.
  await page.evaluate(() => window.postMessage('filebox-preview-document', '*'));
  await registerAgain(page, counts);
  await expect(page.frameLocator('iframe').getByLabel('Note')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(counts).toMatchObject({ sessions: 2, documents: 1, stats: 2 });
});

for (const pending of [true, false]) {
  test('one poll failure leaves a ' + (pending ? 'loading' : 'changed') + ' document intact', async ({ page }) => {
    const counts = await mockHub(page);
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const navigation = page.waitForRequest('/api/test-document?*');
    if (pending) await page.route('/api/test-document?*', async route => {
      await wait;
      await route.fallback();
    }, { times: 1 });
    await page.getByText('report.html', { exact: true }).first().click();
    await navigation;
    const frame = page.locator('iframe[title="HTML Preview"]');
    const original = await frame.elementHandle();
    const note = frame.contentFrame().getByLabel('Note');
    if (!pending) {
      await note.fill('Still reading');
      await page.route('/api/fs/stat?*', route => route.fulfill({ json: { stat: {
        path: '/report.html', entry_type: 'file', denied: false, size: 17, modified: 'new',
      } } }));
    }
    await page.route('/api/agents', route => route.fulfill({
      status: 503, json: { error: 'hub_overloaded', retryable: true },
    }), { times: 1 });
    await pollAgents(page);
    await expect(page.getByText('The agent is offline.')).toBeVisible();
    release();
    const checked = page.waitForResponse('/api/fs/stat?*');
    await pollAgents(page);
    await checked;
    if (!pending) await expect(page.getByText('The remote file has changed.')).toBeVisible();
    await expect(note).toHaveValue(pending ? '' : 'Still reading');
    expect(await frame.evaluate((el, prior) => el === prior, original)).toBe(true);
    expect(counts).toMatchObject({ sessions: 1, documents: 1 });
  });
}

test('a permanent refusal is not retried on a new registration', async ({ page }) => {
  const counts = await mockHub(page);
  await page.route('/api/preview/sessions', route => route.fulfill({
    status: 400, json: { error: 'invalid_preview_path', message: 'Cannot preview this path', retryable: false },
  }), { times: 1 });
  await page.getByText('report.html', { exact: true }).first().click();
  const refusal = page.getByRole('alert');
  await expect(refusal).toBeVisible();
  await registerAgain(page, counts);
  await expect.poll(() => counts.stats).toBe(2);
  await expect(refusal).toBeVisible();
  expect(counts.sessions).toBe(0);
  expect(counts.documents).toBe(0);
});

test('retries a disconnected session probe and respects explicit cancellation across reconnects', async ({ page }) => {
  const counts = await mockHub(page);
  await page.route('/api/preview/sessions', route => route.fulfill({
    status: 503, json: { error: 'backend_offline', retryable: true },
  }), { times: 1 });
  await page.getByText('report.html', { exact: true }).first().click();
  await expect(page.frameLocator('iframe').getByLabel('Note')).toBeVisible();
  const navigation = page.waitForRequest('/api/test-document?*');
  await page.route('/api/test-document?*', async () => { await page.waitForEvent('close', { timeout: 0 }); }, { times: 1 });
  await page.getByTitle('Reload preview', { exact: true }).click();
  await navigation;
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await registerAgain(page, counts);
  await expect.poll(() => counts.stats).toBe(2);
  await expect(page.getByRole('alert')).toHaveText('Cancelled');
  expect(counts.documents).toBe(1);
  expect(counts.sessions).toBe(1);
});
