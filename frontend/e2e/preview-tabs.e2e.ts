import { expect, test, type Locator, type Page } from '@playwright/test';
import { file, serveFiles } from './preview-fixtures';

test.use({ viewport: { width: 1660, height: 900 } });

const longName = '2026-study-follow-up-measurement-' + 'interval-'.repeat(10) + '3.md';
const files = ['a.md', 'b.md', longName];

async function openFiles(page: Page) {
  const documents = new Map(files.map((name, i) => {
    const title = ['Study overview', 'Trial A', 'Trial B'][i];
    const body = [
      '# ' + title,
      '## Measurements',
      '| Metric | Before | After |',
      '| :--- | ---: | ---: |',
      '| Accuracy | 72% | ' + (80 + i * 3) + '% |',
      '| Runtime | 48 s | ' + (46 - i * 6) + ' s |',
      '',
      '## Notes',
      'All measurements use the same test set. Times are medians over ten runs.',
    ].join('\n');
    return ['/' + name, { title, body }] as const;
  }));
  const bodies = Object.fromEntries(Array.from(documents, ([path, doc]) => [path, Buffer.from(doc.body)]));
  const calls = await serveFiles(page, undefined, bodies);
  for (const name of files) {
    await file(page, name).click();
    await expect(page.getByRole('heading', { name: documents.get('/' + name)!.title })).toBeVisible();
  }
  return calls.raw;
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw Error('Missing visible preview control');
  return rect;
}

test('short chip center, keyboard focus and middle click each have a single target', async ({ page }) => {
  await openFiles(page);
  const tabs = page.getByRole('tab');
  await page.locator('[data-preview-tab]').first().click();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.first()).toHaveCSS('outline-style', 'none');
  await expect(page.locator('[data-preview-tab]').first()).toHaveCSS('box-shadow', /0px 2px 0px 0px inset/);
  const strip = page.getByRole('tablist');
  await expect(strip.getByRole('button')).toHaveCount(files.length);
  for (const name of files) {
    await expect(strip.getByRole('button', { name: 'Close ' + name, exact: true })).toBeVisible();
  }
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveCSS('outline-style', 'solid');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Space');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await tabs.nth(1).click({ button: 'middle' });
  await expect(tabs).toHaveText(['a.md', longName]);
  await tabs.first().click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Tab actions' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /pin/i })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Close other tabs' }).click();
  await expect(page.getByRole('heading', { name: 'Study overview' })).toBeVisible();
  await page.getByLabel('Tab actions for a.md').click();
  await page.getByRole('menuitem', { name: 'Reopen closed tab' }).click();
  await expect(tabs).toHaveText(['a.md', longName]);
  await page.getByTitle('Jump to open preview').click();
  await page.getByLabel('Filter open previews').fill('interval-3');
  await expect(page.getByRole('listbox', { name: 'Open previews' }).getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox', { name: 'Open previews' })).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
});

test('closing all tabs affects only the chosen pane and reopening restores both sides', async ({ page }) => {
  await openFiles(page);
  await page.getByLabel('Tab actions for ' + longName).click();
  await page.getByRole('menuitem', { name: 'Move to other pane' }).click();
  const panes = page.locator('[data-preview-header]');
  await expect(panes).toHaveCount(2);
  await panes.first().getByTitle('Tab actions').click();
  await page.getByRole('menuitem', { name: 'Close all tabs', exact: true }).click();
  await expect(panes).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Trial B' })).toBeVisible();
  for (const name of [longName, 'b.md']) {
    await page.getByLabel('Tab actions for ' + name).click();
    await page.getByRole('menuitem', { name: 'Reopen closed tab' }).click();
  }
  await expect(panes).toHaveCount(2);
  await expect(panes.first().getByRole('tab')).toHaveText(['a.md', 'b.md']);
  await expect(panes.last().getByRole('tab', { selected: true })).toHaveText(longName);
});

test('reorder, split by dragging, cancel resize, move and merge without rereading a file', async ({ page }) => {
  const reads = await openFiles(page);
  const tabs = page.getByRole('tab');
  const first = await box(tabs.first());
  const second = await box(tabs.nth(1));
  await page.mouse.move(first.x + 8, first.y + 12);
  await page.mouse.down();
  await page.mouse.move(second.x + second.width - 1, second.y + 12, { steps: 6 });
  await page.mouse.up();
  // The title ends before the separate close button.
  await expect(tabs.first()).toHaveText('b.md');
  const left = page.locator('[data-preview-header=left]');
  const right = page.locator('[data-preview-header=right]');
  const area = await box(page.locator('[data-preview-host]'));
  const moved = await box(tabs.nth(1));
  await page.mouse.move(moved.x + 12, moved.y + 10);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width - 64, area.y + 140, { steps: 8 });
  await expect(right).toHaveCount(0);
  await page.mouse.up();
  await expect(right.getByRole('tab')).toHaveText('a.md');
  const divider = page.getByRole('separator', { name: 'Resize preview panes' });
  const start = await box(divider);
  await page.mouse.move(start.x + 2, start.y + 120);
  await page.mouse.down();
  await page.mouse.move(start.x + 50, start.y + 120, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await box(divider)).x).toBe(start.x);
  await page.mouse.move(start.x + 2, start.y + 120);
  await page.mouse.down();
  await page.mouse.move(start.x + 50, start.y + 120, { steps: 8 });
  await expect.poll(async () => (await box(divider)).x).toBeGreaterThan(start.x + 20);
  await page.mouse.up();
  await expect.poll(async () => (await box(divider)).x).toBeGreaterThan(start.x + 20);
  const tab = await box(right.getByRole('tab'));
  const landing = await box(left.getByRole('tab').first());
  await page.mouse.move(tab.x + 4, tab.y + 14);
  await page.mouse.down();
  await page.mouse.move(landing.x + 2, landing.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect(divider).toHaveCount(0);
  await expect(left.getByRole('tab')).toHaveText(files);
  expect([...reads.entries()]).toEqual(files.map(name => ['/' + name, 1]));
});

test('disabling the split retains the other pane in the picker and restores the same selections', async ({ page }) => {
  await openFiles(page);
  await page.getByRole('tab', { name: 'b.md' }).click();
  await page.getByLabel('Tab actions for b.md').click();
  await page.getByRole('menuitem', { name: 'Copy to other pane' }).click();
  const headers = page.locator('[data-preview-header]');
  await expect(headers).toHaveCount(2);
  const toggle = async () => {
    await headers.last().getByTitle('Tab actions').click();
    await page.getByRole('menuitem', { name: 'Preview options' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Side-by-side previews' }).click();
  };
  await toggle();
  await expect(headers).toHaveCount(1);
  await page.getByTitle('Jump to open preview').click();
  await expect(page.getByRole('listbox', { name: 'Open previews' }).getByRole('option')).toHaveCount(4);
  await page.getByRole('listbox', { name: 'Open previews' }).getByRole('option').first().click();
  await expect(headers).toHaveAttribute('data-preview-header', 'left');
  await toggle();
  await expect(headers).toHaveCount(2);
  await expect(headers.first().getByRole('tab', { selected: true })).toHaveText('a.md');
  await expect(headers.last().getByRole('tab', { selected: true })).toHaveText('b.md');
});

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, isMobile: true, colorScheme: 'dark' });

  test('system and toolbar Back each dismiss the popup first and keep both panes intact', async ({ page }) => {
    await openFiles(page);
    await page.getByLabel('Tab actions for ' + longName).tap();
    await page.getByRole('menuitem', { name: 'Move to other pane' }).tap();
    const headers = page.locator('[data-preview-header]');
    await expect(headers).toHaveCount(2);
    await headers.first().getByTitle('Expand preview').tap();
    await expect(headers.last().getByTitle('Restore split view')).toBeVisible();
    await expect(headers.last().getByRole('button', { name: 'Single pane' })).toHaveText('');
    if (process.env.FILEBOX_CAPTURE_PREVIEWS) await page.screenshot({ path: '../output/playwright/tabs/split.png' });
    await page.setViewportSize({ width: 320, height: 660 });
    await expect(headers).toHaveCount(1);
    const back = page.getByTitle('Back to files');
    const menu = page.getByRole('menu', { name: 'Tab actions' });
    await expect(back).toBeVisible();
    const controls = headers.getByRole('button', { name: 'Close preview', exact: true });
    const rightmost = await box(controls);
    expect(rightmost.x + rightmost.width).toBeLessThanOrEqual(320);
    await headers.getByTitle('Tab actions').tap();
    await expect(menu).toBeVisible();
    if (process.env.FILEBOX_CAPTURE_PREVIEWS) await page.screenshot({ path: '../output/playwright/tabs/narrow.png' });
    await page.goBack();
    await expect(menu).toHaveCount(0);
    await expect(back).toBeVisible();
    await page.goBack();
    const resume = page.getByRole('button', { name: 'Show previews (3)' });
    await expect(resume).toBeVisible();
    await resume.tap();
    await headers.getByTitle('Jump to open preview').tap();
    const picker = page.getByRole('listbox', { name: 'Open previews' });
    await expect(picker.getByRole('option')).toHaveCount(3);
    await page.getByLabel('Filter open previews').fill('b.md');
    await page.setViewportSize({ width: 320, height: 320 });
    await expect(picker.getByRole('option')).toHaveCount(1);
    await expect(picker).toBeInViewport();
    await page.setViewportSize({ width: 320, height: 660 });
    await back.tap();
    await expect(picker).toHaveCount(0);
    await expect(back).toBeVisible();
    await back.tap();
    await expect(resume).toBeVisible();
    await page.setViewportSize({ width: 1660, height: 900 });
    await expect(headers).toHaveCount(2);
    await expect(headers.first().getByRole('tab', { selected: true })).toHaveText('b.md');
    await expect(headers.last().getByRole('tab', { selected: true })).toHaveText(longName);
  });
});
