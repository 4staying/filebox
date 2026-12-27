import { expect, test, type Page } from '@playwright/test';
import { file, serveFiles } from './preview-fixtures';

test.use({ viewport: { width: 1440, height: 1080 } });

const names = Array.from({ length: 20 }, (_, i) => String(i).padStart(2, '0') + '.md');
const files = Object.fromEntries(names.map(name => ['/' + name, Buffer.from('# ' + name)]));
const headers = (page: Page) => page.locator('[data-preview-header]');
const active = (page: Page) => page.locator('[data-preview-pane]');
const total = (reads: Map<string, number>) => [...reads.values()].reduce((sum, count) => sum + count, 0);
async function settings(page: Page, name: string) {
  await headers(page).last().getByTitle('Tab actions').click();
  await page.getByRole('menuitem', { name: 'Preview options' }).click();
  await page.getByRole('menuitemcheckbox', { name }).click();
}
async function openAs(page: Page, name: string, mode: string) {
  await file(page, name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: mode, exact: true }).click();
}

test('Escape hides the workspace and arrow browsing reuses only a temporary tab', async ({ page }) => {
  const { stat, raw } = await serveFiles(page, undefined, files);
  await openAs(page, '00.md', 'Open in background');
  expect(total(stat)).toBe(0);
  expect(total(raw)).toBe(0);
  const resume = page.getByRole('button', { name: 'Show previews (1)' });
  await resume.click();
  await expect(active(page).getByRole('heading')).toHaveText('00.md');
  await headers(page).getByTitle('Tab actions').click();
  await expect(page.getByRole('menu', { name: 'Tab actions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Tab actions' })).toHaveCount(0);
  await expect(active(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(active(page)).toHaveCount(0);
  await resume.click();
  await expect(active(page).getByRole('heading')).toHaveText('00.md');
  expect(raw.get('/00.md')).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect(active(page).getByRole('heading')).toHaveText('01.md');
  await expect(page.getByRole('tab')).toHaveText(['00.md', '01.md']);
  await expect(page.getByRole('tab', { selected: true })).toHaveCSS('font-style', 'italic');
  await page.keyboard.press('ArrowRight');
  await expect(active(page).getByRole('heading')).toHaveText('02.md');
  await expect(page.getByRole('tab')).toHaveText(['00.md', '02.md']);
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab')).toHaveText(['00.md', '01.md']);
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('00.md');
  await expect(page.getByRole('tab')).toHaveText(['00.md', '01.md']);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('01.md');
  await settings(page, 'Temporary previews');
  await file(page, '03.md').dblclick();
  await file(page, '04.md').click();
  await file(page, '05.md').click();
  await expect(page.getByRole('tab')).toHaveText(['00.md', '03.md', '05.md']);
  await openAs(page, '06.md', 'Open in other pane');
  await expect(active(page)).toHaveCount(2);
  await expect(active(page).getByRole('heading')).toHaveText(['05.md', '06.md']);
});

test('20 tabs keep both selections across breakpoints and reload only the two visible documents', async ({ page }) => {
  const { stat, raw } = await serveFiles(page, undefined, files);
  await file(page, names[0]).click();
  await expect(active(page).getByRole('heading')).toBeVisible();
  for (const name of names.slice(1, -1)) await openAs(page, name, 'Open in background');
  await openAs(page, names.at(-1)!, 'Open in other pane');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(20);
  await expect(active(page).getByRole('heading')).toHaveText(['00.md', '19.md']);
  expect(total(raw)).toBe(2);
  await settings(page, 'Restore after reload');
  for (const width of [767, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(active(page)).toHaveCount(1);
    await expect(active(page).getByRole('heading')).toHaveText('19.md');
  }
  await page.getByTitle('Back to files').click();
  await expect(page.getByRole('button', { name: 'Show previews (20)' })).toBeVisible();
  for (const width of [768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(active(page)).toHaveCount(width === 768 ? 1 : 2);
  }
  await expect(tabs).toHaveCount(20);
  stat.clear();
  raw.clear();
  await page.reload();
  await expect(active(page).getByRole('heading')).toHaveText(['00.md', '19.md']);
  await expect(tabs).toHaveCount(20);
  expect([...stat.keys()].sort()).toEqual(['/00.md', '/19.md']);
  expect(total(raw)).toBe(2);
  await settings(page, 'Restore after reload');
  await page.reload();
  await expect(file(page, '00.md')).toBeVisible();
  await expect(active(page)).toHaveCount(0);
});

test('independent Agent layouts, remapped roots and login partitions', async ({ page }) => {
  await serveFiles(page, undefined, files);
  let path = '/projects';
  let scope = 'a'.repeat(64);
  await page.route('/api/agents', route => route.fulfill({
    headers: { 'x-filebox-workspace-scope': scope },
    json: ['a', 'b'].map(id => ({
      id, name: id === 'a' ? 'First' : 'Second', status: 'online', rtt_ms: null, collections: [],
      roots: [{ name: 'data', path_display: id === 'a' ? path : '/', enabled: true, pinned_folders: [] }],
    })),
  }));
  await page.reload();
  await page.getByText('00.md', { exact: true }).first().click();
  await settings(page, 'Restore after reload');
  await page.getByTitle(/^Second \(Online/).click();
  await expect(active(page)).toHaveCount(0);
  await page.getByText('01.md', { exact: true }).first().click();
  await expect(active(page).getByRole('heading')).toHaveText('01.md');
  await page.getByTitle(/^First \(Online/).click();
  await expect(active(page).getByRole('heading')).toHaveText('00.md');
  path = '/mapped-elsewhere';
  await page.reload();
  await expect(page.getByTitle(/^First \(Online/)).toBeVisible();
  await expect(active(page)).toHaveCount(0);
  await page.getByTitle(/^Second \(Online/).click();
  await expect(active(page).getByRole('heading')).toHaveText('01.md');
  scope = 'b'.repeat(64);
  await page.reload();
  await expect(page.getByTitle(/^First \(Online/)).toBeVisible();
  await expect(active(page)).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('filebox.preview.')))).toEqual([]);
});

test('disabling caching evicts only inactive bytes and clearing recovery keeps open tabs', async ({ page }) => {
  const { raw } = await serveFiles(page, undefined, files);
  await file(page, '00.md').click();
  await expect(active(page).getByRole('heading')).toHaveText('00.md');
  await file(page, '01.md').click();
  await expect(active(page).getByRole('heading')).toHaveText('01.md');
  await settings(page, 'Restore after reload');
  await settings(page, 'Cache inactive files');
  expect(total(raw)).toBe(2);
  await page.getByRole('tab', { name: '00.md' }).click();
  await expect(active(page).getByRole('heading')).toHaveText('00.md');
  expect(raw.get('/00.md')).toBe(2);
  await settings(page, 'Cache inactive files');
  await page.getByRole('tab', { name: '01.md' }).click();
  await expect(active(page).getByRole('heading')).toHaveText('01.md');
  await page.getByRole('tab', { name: '00.md' }).click();
  await expect(active(page).getByRole('heading')).toHaveText('00.md');
  expect(raw.get('/00.md')).toBe(2);
  await headers(page).getByTitle('Tab actions').click();
  await page.getByRole('menuitem', { name: 'Preview options' }).click();
  await page.getByRole('menuitem', { name: 'Clear saved previews' }).click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await page.reload();
  await expect(file(page, '00.md')).toBeVisible();
  await expect(active(page)).toHaveCount(0);
});
