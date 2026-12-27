import { expect, test, type Locator, type Page } from '@playwright/test';
import { file, serveFiles } from './preview-fixtures';

const active = (page: Page) => page.locator('[data-preview-pane]');
const tab = (page: Page, name: string) => page.getByRole('tab').filter({ hasText: name });
const header = (page: Page) => page.locator('[data-preview-header]');

async function action(page: Page, name: string) {
  await header(page).getByTitle('Tab actions', { exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function setOffset(locator: Locator, top: number, left = 0) {
  await locator.evaluate((el, point) => el.scrollTo(point), { top, left });
  await expectOffset(locator, top, left);
}

async function expectOffset(locator: Locator, top: number, left = 0) {
  await expect.poll(() => locator.evaluate((el, point) =>
    Math.max(Math.abs(el.scrollTop - point.top), Math.abs(el.scrollLeft - point.left)), { top, left }),
  ).toBeLessThanOrEqual(2);
}

async function expectPdf(pane: Locator, number: number, fraction: number) {
  const slot = pane.locator(`[data-page-num="${number}"]`);
  await expect(slot.locator('canvas')).toBeVisible();
  await expect.poll(() => slot.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return (el.closest('[data-pdf-scroll]')!.getBoundingClientRect().top - rect.top) / rect.height;
  })).toBeCloseTo(fraction, 2);
}

async function goToPage(pane: Locator, number: number, fraction: number) {
  await pane.locator(`[data-page-num="${number}"]`).evaluate((el, ratio) => {
    const scroll = el.closest('[data-pdf-scroll]')!;
    const rect = el.getBoundingClientRect();
    scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top + ratio * rect.height;
  }, fraction);
  await expectPdf(pane, number, fraction);
}

test.use({ viewport: { width: 1600, height: 850 } });

test('Markdown positions, CSV table and raw scroll and SVG transforms restore automatically', async ({ page }) => {
  const calls = await serveFiles(page);
  const md = active(page).locator('.markdown').locator('..');
  const table = active(page).locator('table').locator('..');
  const raw = active(page).locator('pre');
  await file(page, 'm.md').click();
  await setOffset(md, 1753);
  await file(page, 't.csv').click();
  await setOffset(table, 950, 675);
  await tab(page, 'm.md').click();
  await expectOffset(md, 1753);
  expect(calls.raw.get('/m.md')).toBe(1);
  await setOffset(md, 2140);
  await tab(page, 't.csv').click();
  await expectOffset(table, 950, 675);
  await active(page).getByText('Raw', { exact: true }).click();
  await setOffset(raw, 540, 365);
  await file(page, 'i.svg').click();
  await active(page).getByTitle('Zoom in').click();
  await active(page).getByTitle('Rotate right').click();
  await tab(page, 't.csv').click();
  await expectOffset(raw, 540, 365);
  await active(page).getByText('Table', { exact: true }).click();
  await expectOffset(table, 950, 675);
  await tab(page, 'i.svg').click();
  await expect(active(page).getByText('110%')).toBeVisible();
  await expect(active(page).locator('img')).toHaveAttribute('style', /rotate\(90deg\)/);
  await tab(page, 'm.md').click();
  await expectOffset(md, 2140);
  await header(page).getByTitle('Refresh preview').click();
  await expect.poll(() => calls.raw.get('/m.md')).toBe(2);
  await expectOffset(md, 2140);
});

test('closing one pane keeps a pending shared PDF read alive', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const calls = await serveFiles(page, pending);
  await file(page, 'a.pdf').click();
  await expect.poll(() => calls.raw.get('/a.pdf')).toBe(1);
  await action(page, 'Copy to other pane');
  await expect(active(page)).toHaveCount(2);
  await header(page).first().getByLabel('Close preview').click();
  release();
  await expect(active(page)).toHaveCount(1);
  await expect(active(page).locator('[data-page-num="1"] canvas')).toBeVisible();
  expect(calls.stat.get('/a.pdf')).toBe(1);
  expect(calls.raw.get('/a.pdf')).toBe(1);
});

test('PDF copies keep independent document coordinates through resize, tab switches and refresh', async ({ page }) => {
  const calls = await serveFiles(page);
  await file(page, 'a.pdf').click();
  await goToPage(active(page), 5, .36);
  await action(page, 'Copy to other pane');
  await expect(active(page)).toHaveCount(2);
  const left = page.locator('[data-preview-pane="left"]');
  const right = page.locator('[data-preview-pane="right"]');
  await expectPdf(left, 5, .36);
  await expectPdf(right, 5, .36);
  await right.getByText('125%', { exact: true }).click();
  await goToPage(right, 37, .24);
  await expectPdf(left, 5, .36);
  expect(calls.raw.get('/a.pdf')).toBe(1);
  await file(page, 'm.md').click();
  await expect(right.locator('.markdown')).toBeVisible();
  await header(page).last().getByRole('tab', { name: 'a.pdf' }).click();
  await expectPdf(right, 37, .24);
  await expect(right.getByText('125%')).toHaveAttribute('aria-pressed', 'true');
  await header(page).first().getByTitle('Refresh preview').click();
  await expect.poll(() => calls.raw.get('/a.pdf')).toBe(2);
  await expectPdf(left, 5, .36);
  await expectPdf(right, 37, .24);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(active(page)).toHaveCount(1);
  await page.setViewportSize({ width: 1600, height: 850 });
  await expectPdf(left, 5, .36);
  await expectPdf(right, 37, .24);
});

test('PDFs stay mounted automatically until the fourth inactive viewer evicts the oldest', async ({ page }) => {
  await serveFiles(page);
  await file(page, 'a.pdf').click();
  await goToPage(active(page), 9, .54);
  const id = await active(page).getAttribute('data-preview-body');
  const first = page.locator(`[data-preview-body="${id}"]`);
  const original = await first.elementHandle();
  for (const next of ['b.pdf', 'c.pdf', 'd.pdf']) {
    await file(page, next).click();
    await expect(active(page).locator('[data-page-num="1"] canvas')).toBeVisible();
    await expect(first).toHaveAttribute('aria-hidden', 'true');
    expect(await first.evaluate((el, node) => el === node, original)).toBe(true);
  }
  await file(page, 'm.md').click();
  await expect(page.locator('[data-preview-body][inert]')).toHaveCount(3);
  await expect(first).toHaveCount(0);
  await tab(page, 'a.pdf').click();
  await expectPdf(active(page), 9, .54);
});

test('search navigates the existing Monaco model, with no extra raw request', async ({ page }) => {
  const calls = await serveFiles(page);
  await file(page, 'code.py').click();
  const code = active(page).locator('.monaco-editor').first();
  await expect(code).toBeVisible({ timeout: 15_000 });
  const node = await code.elementHandle();
  await page.getByTitle('Search', { exact: true }).click();
  await page.getByRole('button', { name: 'Content', exact: true }).click();
  const query = page.getByLabel('Content regex pattern');
  await query.fill('find_me_');
  await query.press('Enter');
  const hits = page.getByLabel('Open in preview pane', { exact: true });
  await hits.nth(0).click();
  await expect(code.getByText('find_me_120', { exact: true })).toBeVisible();
  await hits.nth(1).click();
  await expect(code.getByText('find_me_3286', { exact: true })).toBeVisible();
  await hits.nth(2).click();
  await expect(active(page).getByText(/file may have changed/)).toBeVisible();
  expect(await code.evaluate((el, previous) => el === previous, node)).toBe(true);
  expect(calls.raw.get('/code.py')).toBe(1);
  await page.getByLabel('Close search').click();
  await file(page, 'm.md').click();
  await tab(page, 'code.py').click();
  await expect(code.getByText('find_me_3600', { exact: true })).toBeVisible();
});

test('20 round trips preserve Markdown and table coordinates, then restore only foreground reads', async ({ page }) => {
  const calls = await serveFiles(page);
  const md = active(page).locator('.markdown').locator('..');
  const table = active(page).locator('table').locator('..');
  await file(page, 'm.md').click();
  await setOffset(md, 1753);
  await file(page, 't.csv').click();
  await setOffset(table, 870, 650);
  for (let i = 0; i < 20; i++) {
    await tab(page, 'm.md').click();
    await expectOffset(md, 1753);
    await tab(page, 't.csv').click();
    await expectOffset(table, 870, 650);
  }
  expect(Object.fromEntries(calls.raw)).toEqual({ '/m.md': 1, '/t.csv': 1 });
  await action(page, 'Preview options');
  await page.getByRole('menuitemcheckbox', { name: 'Restore after reload' }).click();
  await page.reload();
  await expectOffset(table, 870, 650);
  expect(Object.fromEntries(calls.raw)).toEqual({ '/m.md': 1, '/t.csv': 2 });
  await tab(page, 'm.md').click();
  await expectOffset(md, 1753);
});
