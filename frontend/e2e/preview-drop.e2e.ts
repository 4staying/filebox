import { expect, test, type Locator, type Page } from '@playwright/test';
import { file, serveFiles } from './preview-fixtures';

test.use({ viewport: { width: 1220, height: 840 } });

const files = Object.fromEntries(['first.md', 'second.md', 'third.md', 'fourth.md'].map(name =>
  ['/' + name, Buffer.from('# Document ' + name)],
));
const workspace = (page: Page) => page.locator('[data-preview-workspace]');
const host = (page: Page) => page.locator('[data-preview-host]');
const pane = (page: Page, id: string) => page.locator('[data-preview-pane=' + id + ']');
const headers = (page: Page) => page.locator('[data-preview-header]');

async function drag(page: Page, source: Locator, target: Locator, fraction: number, steps = 1) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * fraction, to.y + to.height / 2, { steps });
  await page.mouse.up();
}

for (const width of [1220, 1660]) {
  test('file rows land in the requested pane regardless of previous focus at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 840 });
    const { raw } = await serveFiles(page, undefined, files);
    await file(page, 'first.md').click();
    await expect(host(page).getByRole('heading')).toHaveText('Document first.md');
    if (width === 1220) expect((await host(page).boundingBox())!.width).toBeLessThan(528);
    const drop = async (name: string, x: number) => {
      await drag(page, file(page, name), host(page), x);
      await expect(page.locator('[data-preview-file-drag]')).toHaveCount(0);
      await expect(headers(page)).toHaveCount(2);
    };
    await drop('second.md', .81);
    await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document second.md');
    await expect(pane(page, 'left').getByRole('heading')).toHaveText('Document first.md');
    const divider = page.getByRole('separator', { name: 'Resize preview panes' });
    const start = (await divider.boundingBox())!;
    await page.mouse.move(start.x + 2, start.y + 150);
    await page.mouse.down();
    await page.mouse.move(start.x + 70, start.y + 150, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await divider.boundingBox())!.x).toBeGreaterThan(start.x + 60);
    const adjusted = (await divider.boundingBox())!.x;
    await drop('third.md', .20);
    expect((await divider.boundingBox())!.x).toEqual(adjusted);
    await expect(pane(page, 'left').getByRole('heading')).toHaveText('Document third.md');
    await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document second.md');
    await drop('third.md', .82);
    await expect(host(page).getByRole('heading')).toHaveText(['Document third.md', 'Document third.md']);
    expect(raw.get('/third.md')).toBe(1);
    await drop('first.md', .22);
    await expect(pane(page, 'left').getByRole('heading')).toHaveText('Document first.md');
    await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document third.md');
    await expect(headers(page).first()).toHaveAccessibleName(/focused/);
    expect([...raw.values()]).toEqual([1, 1, 1]);
  });
}

test('one click creates or resumes a comparison even with less than 528px initially available', async ({ page }) => {
  await page.setViewportSize({ width: 864, height: 780 });
  const { raw } = await serveFiles(page, undefined, files);
  await file(page, 'first.md').click();
  const compare = page.getByRole('button', { name: 'Side by side', exact: true });
  await compare.click();
  await expect(host(page).getByRole('heading')).toHaveText(['Document first.md', 'Document first.md']);
  await expect(headers(page)).toHaveCount(2);
  expect(raw.get('/first.md')).toBe(1);
  await page.getByRole('button', { name: 'Single pane' }).first().click();
  await expect(headers(page)).toHaveCount(1);
  await expect(file(page, 'second.md')).toBeVisible();
  await compare.click();
  await expect(headers(page)).toHaveCount(2);
  await expect(page.getByRole('tab')).toHaveCount(2);
});

test('files dropped onto the header and tabs dragged into a folded right pane reach their targets', async ({ page }) => {
  await serveFiles(page, undefined, files);
  await file(page, 'first.md').click();
  await file(page, 'second.md').click();
  await drag(page, file(page, 'third.md'), headers(page).first(), .84);
  await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document third.md');
  await headers(page).first().getByRole('button', { name: 'Single pane' }).click();
  await expect(headers(page)).toHaveCount(1);
  await drag(page, page.getByRole('tab', { name: 'first.md' }), host(page), .80);
  await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document first.md');
  await expect(pane(page, 'left').getByRole('heading')).toHaveText('Document second.md');
  await expect(headers(page).last().getByRole('tab')).toHaveText(['third.md', 'first.md']);
});

test('a fast file drag across an iframe keeps its session and opens the other file', async ({ page }) => {
  await serveFiles(page, undefined, { ...files, '/page.html': Buffer.from('HTML') });
  await page.route('/api/preview/sessions', route => route.fulfill({
    json: { base_url: '/frame', document_url: '/frame', expires_in_sec: 120 },
  }));
  await page.route('/frame', route => route.fulfill({ contentType: 'text/html', body: '<input aria-label="Note">' }));
  await file(page, 'page.html').click();
  const note = page.frameLocator('iframe[title="HTML Preview"]').getByLabel('Note');
  await note.fill('Frame kept');
  await drag(page, file(page, 'second.md'), host(page), .76);
  await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document second.md');
  await expect(note).toHaveValue('Frame kept');
});

test('long filenames share space and pointer clicks on clipped titles leave scroll unchanged', async ({ page }) => {
  const names = ['01-从这里开始.md', '06-Signal-summary.md', '04-Dashboard-report.md', 'notes.md', 'other.md'];
  await serveFiles(page, undefined, Object.fromEntries(names.map(name => ['/' + name, Buffer.from('# ' + name)])));
  const tabs = page.getByRole('tab');
  const strip = page.getByRole('tablist');
  for (const name of names.slice(0, 3)) await file(page, name).click();
  await drag(page, tabs.first(), tabs.nth(1), .5);
  await expect(tabs).toHaveText([names[1], names[0], names[2]]);
  expect(await strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  for (const name of names.slice(3)) await file(page, name).click();
  await strip.evaluate(el => { el.scrollLeft = 26; });
  const rect = (await strip.boundingBox())!;
  await page.mouse.click(rect.x + 12, rect.y + 12);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  expect(await strip.evaluate(el => el.scrollLeft)).toBe(26);
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  expect(await strip.evaluate(el => el.scrollLeft)).toBeGreaterThan(26);
});

test('reordering and rapid tab changes keep every chip in place during slow revalidation', async ({ page }) => {
  await serveFiles(page, undefined, files);
  const names = ['first.md', 'second.md', 'third.md'];
  for (const name of names) {
    await file(page, name).click();
    await expect(host(page).getByRole('heading')).toHaveText('Document ' + name);
  }
  const tabs = page.getByRole('tab');
  await drag(page, tabs.first(), page.locator('[data-preview-tab]').nth(1), .87, 5);
  await expect(tabs).toHaveText(['second.md', 'first.md', 'third.md']);
  // Hold metadata checks open long enough for the accessible busy icon.
  await page.route('/api/fs/stat**', async route => {
    await new Promise(resolve => setTimeout(resolve, 390));
    await route.fallback();
  });
  await page.clock.setFixedTime(new Date(Date.now() + 5000));
  const geometry = () => workspace(page).locator('[data-preview-tab]').evaluateAll(rows => rows.map(row => {
    const rect = row.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height];
  }));
  const before = await geometry();
  await tabs.first().click();
  await expect(tabs.first().getByRole('img', { name: 'Checking file' })).toBeVisible();
  expect(await geometry()).toEqual(before);
  for (let i = 0; i < 12; i++) {
    await tabs.nth(i % 3).click();
    await expect(tabs.nth(i % 3)).toHaveAttribute('aria-selected', 'true');
    expect(await geometry()).toEqual(before);
  }
  await expect(tabs.getByRole('img', { name: 'Checking file' })).toHaveCount(0);
  expect(await geometry()).toEqual(before);
  const split = page.getByRole('button', { name: 'Side by side', exact: true });
  await expect(split).toHaveText('');
  await expect(split.locator('svg')).toBeVisible();
  await expect(split).toHaveCSS('width', '26px');
  await split.click();
  await expect(headers(page)).toHaveCount(2);
  await expect(pane(page, 'right').getByRole('heading')).toHaveText('Document third.md');
  await expect(pane(page, 'left').getByRole('heading')).toHaveText('Document first.md');
});
