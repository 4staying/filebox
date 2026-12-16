import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('filebox.lastAgent', 'a'));
  await page.route('/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case '/api/health':
        return route.fulfill({ json: { hub: { cookie_suffix: '12345678' } } });
      case '/api/agents':
        return route.fulfill({ json: [{
          id: 'a', name: 'Test', status: 'online', collections: [], rtt_ms: null,
          capabilities: { temp_upload: true }, temp_root_name: 'temp',
          roots: [{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }],
        }] });
      case '/api/access-tokens':
        return route.fulfill({ json: { token: 'test', expires_in_sec: 1800 } });
      case '/api/events':
        // Keep the event stream pending. An immediate EOF would exercise
        // reconnect refreshes during the manual retry scenario.
        await page.waitForEvent('close', { timeout: 0 });
        return;
      case '/api/fs/list':
        return route.fulfill({ json: { items: [], next_cursor: null } });
      default:
        return route.abort();
    }
  });
});

test('a background search survives desktop → mobile → desktop without restarting', async ({ page }) => {
  let searches = 0;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route('/api/agents/a/workspace-search', async route => {
    searches++;
    await pending;
    return route.fulfill({ json: { result: { hits: [], scanned: 123, truncated: false } } });
  });
  await page.goto('/');
  await page.getByTitle('Search', { exact: true }).click();
  const query = page.getByLabel('Filename contains');
  await query.fill('report');
  await query.press('Enter');
  await expect.poll(() => searches).toBe(1);
  await page.getByLabel('Close search').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('button[aria-label="Search"]').click();
  await expect(query).toHaveValue('report');
  await expect(query).toBeDisabled();
  finish();
  await expect(page.getByText('No matches')).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.getByTitle('Drag to move')).toBeVisible();
  await expect(query).toHaveValue('report');
  await expect(page.getByText(/scanned 123/)).toBeVisible();
  expect(searches).toBe(1);
});

test('an Agent error never renders a false empty Transfer list and Retry recovers', async ({ page }) => {
  let overloaded = true;
  await page.route('/api/fs/list?*', async route => {
    if (new URL(route.request().url()).searchParams.get('root') !== 'temp') return route.fallback();
    if (overloaded) {
      return route.fulfill({ json: { items: [], error: 'agent_overloaded: file I/O queue is full' } });
    }
    return route.fulfill({ json: {
      items: [{ name: 'saved.txt', entry_type: 'file', size: 1, modified: null, denied: false }],
      next_cursor: null,
    } });
  });
  await page.goto('/');
  await page.getByTitle('Transfer', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Agent is overloaded');
  await expect(page.getByText('No files yet')).toHaveCount(0);
  overloaded = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('saved.txt', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
