import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 900 } });

async function mockHub(page: Page, office = true) {
  const counts = { sessions: 0, documents: 0, conversions: 0, raw: 0, stats: 0 };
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
          id: 'a', name: 'Test', status: 'online', collections: [], rtt_ms: null,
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
      case '/api/fs/stat':
        counts.stats++;
        return route.fulfill({ json: { stat: { ...items[0], path } } });
      case '/api/preview/sessions':
        counts.sessions++;
        return route.fulfill({ json: {
          base_url: '/api/test-document', document_url: '/api/test-document?session=' + counts.sessions, expires_in_sec: 60,
        } });
      case '/api/test-document':
        counts.documents++;
        return route.fulfill({ contentType: 'text/html', body: '<input aria-label="Note">' });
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
  await page.getByRole('tab', { name: /book.xlsx/ }).last().click();
  await expect(page.getByRole('cell', { name: 'February' })).toHaveCount(1);
  expect(await second.getByLabel('Worksheet').evaluate((node, previous) => node === previous, worksheet)).toBe(true);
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
