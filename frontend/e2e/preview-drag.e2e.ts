import { expect, test, type Locator, type Page } from '@playwright/test';
import { file, serveFiles } from './preview-fixtures';

test.use({ viewport: { width: 1660, height: 900 } });

async function openFiles(page: Page, names: string[]) {
  const files = Object.fromEntries(names.map(name => ['/' + name, Buffer.from('# Preview ' + name)]));
  const { raw } = await serveFiles(page, undefined, files);
  for (const name of names) {
    await file(page, name).click();
    await expect(page.getByRole('heading', { name: 'Preview ' + name, exact: true })).toBeVisible();
  }
  return raw;
}

async function point(locator: Locator, fraction = .5) {
  const rect = await locator.boundingBox();
  if (!rect) throw Error('Missing visible drag target');
  return { x: rect.x + rect.width * fraction, y: rect.y + rect.height / 2 };
}

async function drag(page: Page, source: Locator, destination: Locator, fraction = .5) {
  const from = await point(source);
  const to = await point(destination, fraction);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Exercise a single jump, including the case where no intermediate move
  // event reaches the tab strip before the pointer enters the viewer.
  await page.mouse.move(to.x, to.y);
}

for (const width of [1660, 990]) {
  test('short chip center reorders then splits to the right at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const reads = await openFiles(page, ['a.md', 'b.md', 'c.md']);
    const host = page.locator('[data-preview-host]');
    const chips = page.locator('[data-preview-tab]');
    const ghost = page.locator('[data-preview-drag]');
    const tabs = page.getByRole('tab');
    if (width === 990) expect((await host.boundingBox())!.width).toBeLessThan(528);
    await drag(page, chips.first(), chips.nth(1), .85);
    await expect(ghost).toHaveText('a.md');
    await expect(tabs).toHaveText(['a.md', 'b.md', 'c.md']);
    await page.mouse.up();
    await expect(tabs).toHaveText(['b.md', 'a.md', 'c.md']);
    await drag(page, chips.nth(1), host, .58);
    await expect(ghost).toHaveText('a.md');
    await page.mouse.up();
    const headers = page.locator('[data-preview-header]');
    await expect(headers).toHaveCount(2);
    await expect(headers.last().getByRole('tab', { selected: true })).toHaveText('a.md');
    await expect(headers.last()).toHaveAccessibleName(/focused/);
    await drag(page, chips.first(), host, .82);
    await expect(ghost).toHaveText('b.md');
    await page.mouse.up();
    await expect(headers.last().getByRole('tab', { selected: true })).toHaveText('b.md');
    await expect(headers.last()).toHaveAccessibleName(/focused/);
    await expect(ghost).toHaveCount(0);
    await drag(page, headers.last().getByRole('tab').first(), headers.first().getByTitle('Jump to open preview'));
    await page.mouse.up();
    await expect(headers.first().getByRole('tab')).toHaveText(['c.md', 'a.md']);
    await expect(headers.first()).toHaveAccessibleName(/focused/);
    expect([...reads.values()]).toEqual([1, 1, 1]);
  });
}

test('title center crosses an adjacent tab in either direction while edge drops still insert', async ({ page }) => {
  const names = ['a.md', 'b.md', 'c.md'];
  await openFiles(page, names);
  const tabs = page.getByRole('tab');
  const chips = page.locator('[data-preview-tab]');
  await drag(page, tabs.first(), tabs.nth(1));
  await page.mouse.up();
  await expect(tabs).toHaveText(['b.md', 'a.md', 'c.md']);
  await drag(page, tabs.nth(1), tabs.first());
  await page.mouse.up();
  await expect(tabs).toHaveText(names);
  await drag(page, tabs.first(), chips.last(), .05);
  await page.mouse.up();
  await expect(tabs).toHaveText(['b.md', 'a.md', 'c.md']);
  await drag(page, tabs.last(), chips.first(), .95);
  await page.mouse.up();
  await expect(tabs).toHaveText(['b.md', 'c.md', 'a.md']);
});

test('drag the single file path to split and drag again to restore a folded pane', async ({ page }) => {
  await openFiles(page, ['a.md']);
  const host = page.locator('[data-preview-host]');
  const headers = page.locator('[data-preview-header]');
  await drag(page, headers.getByText('/a.md', { exact: true }), host, .72);
  await expect(page.locator('[data-preview-drag]')).toHaveText('a.md');
  await page.mouse.up();
  await expect(headers).toHaveCount(2);
  await expect(page.getByRole('tab', { selected: true })).toHaveText(['a.md', 'a.md']);
  await headers.last().getByTitle('Tab actions').click();
  await page.getByRole('menuitem', { name: 'Preview options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Side-by-side previews' }).click();
  await expect(headers).toHaveCount(1);
  await drag(page, headers.getByRole('tab'), host, .72);
  await page.mouse.up();
  await expect(headers).toHaveCount(2);
  await expect(page.getByRole('tab', { selected: true })).toHaveText(['a.md', 'a.md']);
});

test('short movement stays a click, dragging starts at 3px and Escape releases the next click', async ({ page }) => {
  await openFiles(page, ['a.md', 'b.md']);
  const tabs = page.getByRole('tab');
  const ghost = page.locator('[data-preview-drag]');
  const p = await point(tabs.first());
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 2, p.y);
  await expect(ghost).toHaveCount(0);
  await page.mouse.up();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await page.mouse.down();
  await page.mouse.move(p.x + 5, p.y);
  await expect(ghost).toBeVisible();
  const end = await point(tabs.last());
  await page.mouse.move(end.x, end.y);
  await page.keyboard.press('Escape');
  await expect(ghost).toHaveCount(0);
  await page.mouse.up();
  await expect(tabs).toHaveText(['a.md', 'b.md']);
  await page.mouse.down();
  await page.mouse.move(end.x + 5, end.y);
  await expect(ghost).toBeVisible();
  await page.mouse.up();
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
});

test('holding a drag at strip edges scrolls both ways and drops at the final scrolled index', async ({ page }) => {
  const names = Array.from({ length: 13 }, (_, i) => 'doc-' + i + '.md');
  await openFiles(page, names);
  const strip = page.getByRole('tablist');
  const chips = page.locator('[data-preview-tab]');
  const tabs = page.getByRole('tab');
  const offset = () => strip.evaluate(el => el.scrollLeft);
  const max = await strip.evaluate(el => el.scrollWidth - el.clientWidth);
  expect(max).toBeGreaterThan(100);
  await drag(page, chips.last(), strip, .006);
  await expect.poll(offset).toBeLessThan(2);
  await page.mouse.up();
  await expect(tabs.first()).toHaveText(names.at(-1)!);
  await drag(page, chips.first(), strip, .994);
  await expect.poll(offset).toBeGreaterThan(max - 2);
  await page.mouse.up();
  await expect(tabs).toHaveText(names);
});

test('one-step drag into a live HTML frame splits the tab and restores frame interaction', async ({ page }) => {
  await serveFiles(page, undefined, { '/a.md': Buffer.from('# Alpha'), '/report.html': Buffer.from('HTML') });
  await page.route('/api/preview/sessions', route => route.fulfill({
    json: { base_url: '/report', document_url: '/report', expires_in_sec: 120 },
  }));
  await page.route('/report', route => route.fulfill({ contentType: 'text/html', body: '<input aria-label="Note">' }));
  await file(page, 'a.md').click();
  await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
  await file(page, 'report.html').click();
  const frame = page.locator('iframe[title="HTML Preview"]');
  const note = frame.contentFrame().getByLabel('Note');
  await note.fill('Initial value');
  const from = await point(page.getByRole('tab', { name: 'a.md' }));
  const to = await point(frame, .75);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Let Chromium publish the new frame hit-test region. No intermediate
  // pointer movement takes place before the single jump over the sandbox.
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ));
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
  const headers = page.locator('[data-preview-header]');
  await expect(headers).toHaveCount(2);
  await expect(headers.last().getByRole('tab', { selected: true })).toHaveText('a.md');
  await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
  await expect(note).toHaveValue('Initial value');
  await note.click();
  await expect(note).toBeFocused();
});

async function mouseDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

for (const handle of ['Pin', 'Close', 'outer edge']) {
  test('whole tab accepts a drag from its ' + handle + ' without firing the button', async ({ page }) => {
    await openFiles(page, ['a.md', 'b.md', 'c.md']);
    const tabs = page.getByRole('tab');
    const source = () => handle === 'outer edge'
      ? point(page.locator('[data-preview-tab]').filter({ hasText: 'a.md' }), .98)
      : point(page.getByRole('button', { name: handle + ' a.md', exact: true }));
    await mouseDrag(page, await source(), await point(tabs.nth(1)));
    await expect(tabs).toHaveText(['b.md', 'a.md', 'c.md']);
    const pin = page.getByRole('button', { name: 'Pin a.md', exact: true });
    await expect(pin).toBeVisible();
    await mouseDrag(page, await source(), await point(page.locator('[data-preview-host]'), .76));
    const headers = page.locator('[data-preview-header]');
    await expect(headers).toHaveCount(2);
    const right = headers.last();
    await expect(right.getByRole('tab', { selected: true })).toHaveText('a.md');
    // Verify that the same buttons still handle a plain click immediately
    // after a drag instead of consuming it as a trailing drag click.
    await pin.click();
    const unpin = page.getByRole('button', { name: 'Unpin a.md', exact: true });
    await expect(unpin).toBeVisible();
    await unpin.click();
    await expect(pin).toBeVisible();
    await page.getByRole('button', { name: 'Close a.md', exact: true }).click();
    await expect(tabs).toHaveText(['b.md', 'c.md']);
  });
}

const wide = 'project-measurements-session-results.md';

test('one continuous drag follows the grab point, reverses across unequal tabs and re-enters the strip', async ({ page }) => {
  const names = ['a.md', 'b.md', wide, 'c.md'];
  const reads = await openFiles(page, names);
  const tabs = page.getByRole('tab');
  const chips = page.locator('[data-preview-tab]');
  const source = chips.nth(1);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const background = await chips.first().evaluate(el => getComputedStyle(el).backgroundColor);
  await chips.first().hover();
  await expect(chips.first()).toHaveCSS('background-color', background);

  // All coordinates refer to the original layout, even after the neighbours
  // have glided out of the way. Grab off-centre to catch a jump to the cursor.
  const [first, origin, long, last] = await chips.evaluateAll(nodes => nodes.map(node => {
    const { x, width } = node.getBoundingClientRect();
    return { x, width };
  }));
  expect(long.width).toBeGreaterThan(origin.width);
  const grab = await point(source, .3);
  const atX = (chip: Locator, x: number) =>
    expect.poll(async () => Math.abs((await point(chip, 0)).x - x)).toBeLessThanOrEqual(1);
  const pull = async (dx: number) => {
    await page.mouse.move(grab.x + dx, grab.y, { steps: 4 });
    await atX(source, origin.x + dx);
    await expect(source).toHaveCSS('box-shadow', /0px 2px 0px 0px inset/);
    await expect(tabs).toHaveText(names);
  };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await pull(31);
  await pull(47);
  await pull(long.width + last.width);
  await atX(chips.nth(2), long.x - origin.width);
  await atX(chips.last(), last.x - origin.width);
  await pull(-first.width);
  await atX(chips.first(), first.x + origin.width);
  await atX(chips.nth(2), long.x);

  const body = await point(page.locator('[data-preview-host]'), .8);
  await page.mouse.move(body.x, body.y);
  const ghost = page.locator('[data-preview-drag]');
  await expect.poll(async () => (await point(ghost)).y).toBeGreaterThan(grab.y + 50);
  await expect(ghost.locator('canvas')).toBeVisible();
  await expect(tabs).toHaveText(names);
  await pull(long.width);
  await expect(ghost.locator('canvas')).toHaveCount(0);
  await atX(chips.nth(2), long.x - origin.width);
  await page.mouse.up();
  await expect(ghost).toHaveCount(0);
  await expect(page.locator('[data-preview-header]')).toHaveCount(1);
  await expect(tabs).toHaveText(['a.md', wide, 'b.md', 'c.md']);
  await expect(page.getByRole('tab', { selected: true })).toHaveText('b.md');
  expect([...reads.values()]).toEqual([1, 1, 1, 1]);
});

for (const direction of ['right', 'left']) {
  test('crossing the near side of an adjacent title moves a tab to the ' + direction, async ({ page }) => {
    const right = direction === 'right';
    const names = right ? ['a.md', 'b.md'] : [wide, 'a.md'];
    await openFiles(page, names);
    const tabs = page.getByRole('tab');
    // Short titles start well before the chip midpoint. A long title can
    // extend past three quarters of its chip, just before the pin button.
    const from = await point(tabs.nth(right ? 0 : 1));
    const to = await point(tabs.nth(right ? 1 : 0), right ? .2 : .96);
    await mouseDrag(page, from, to);
    await expect(tabs).toHaveText([names[1], names[0]]);
  });
}

for (const drift of [5, 14]) {
  test('horizontal reorder tolerates ' + drift + 'px below the strip without splitting', async ({ page }) => {
    const names = ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'];
    await openFiles(page, names);
    const tabs = page.getByRole('tab');
    const bar = (await page.getByRole('tablist').boundingBox())!;
    const y = bar.y + bar.height + drift;
    const first = await point(tabs.first());
    const last = await point(tabs.last());
    // Hold the first tab across the midpoint of the workspace. A diagonal
    // wobble into the toolbar must not turn a reorder into a split.
    await mouseDrag(page, first, { x: last.x, y });
    await expect(page.locator('[data-preview-header]')).toHaveCount(1);
    await expect(tabs).toHaveText([...names.slice(1), names[0]]);
    await mouseDrag(page, await point(tabs.last()), { x: first.x, y });
    await expect(tabs).toHaveText(names);
  });
}

test('dropping a tab on the left half places the dragged document on the physical left', async ({ page }) => {
  await openFiles(page, ['a.md', 'b.md', 'c.md']);
  const headers = page.locator('[data-preview-header]');
  const host = page.locator('[data-preview-host]');
  await mouseDrag(page, await point(page.getByRole('tab', { name: 'b.md' })), await point(host, .23));
  await expect(headers).toHaveCount(2);
  await expect(headers.first().getByRole('tab', { selected: true })).toHaveText('b.md');
  await expect(headers.last().getByRole('tab', { selected: true })).toHaveText('c.md');
  await expect(headers.first()).toHaveAccessibleName(/focused/);
  const dragged = host.getByRole('heading', { name: 'Preview b.md' });
  const original = host.getByRole('heading', { name: 'Preview c.md' });
  await expect(dragged).toBeVisible();
  await expect(original).toBeVisible();
  const middle = await point(host);
  expect((await point(dragged)).x).toBeLessThan(middle.x);
  expect((await point(original)).x).toBeGreaterThan(middle.x);
});

test('ten successive drags work from different parts of the same tab without retries', async ({ page }) => {
  const names = ['a.md', 'b.md', 'c.md'];
  await openFiles(page, names);
  const tabs = page.getByRole('tab');
  const source = page.locator('[data-preview-tab]').filter({ hasText: 'a.md' });
  const other = page.getByRole('tab', { name: 'b.md' });
  const bar = (await page.getByRole('tablist').boundingBox())!;
  const starts = [.2, .5, .65, .84, .98];
  for (let i = 0; i < 10; i++) {
    const from = await point(source, starts[i % starts.length]);
    const to = await point(other, i % 2 ? .9 : .3);
    if (i % 3) to.y = bar.y + bar.height + (i % 3 === 1 ? 5 : 14);
    await mouseDrag(page, from, to);
    await expect(tabs, 'Order after drag ' + (i + 1)).toHaveText(i % 2 ? names : ['b.md', 'a.md', 'c.md']);
  }
  await expect(page.getByRole('button', { name: 'Pin a.md', exact: true })).toBeVisible();
  await expect(page.locator('[data-preview-header]')).toHaveCount(1);
});

async function measurementTabs(page: Page) {
  const csv = '03-Measurements.csv';
  const md = '01-从这里开始.md';
  const { raw } = await serveFiles(page, undefined, {
    ['/' + csv]: Buffer.from('Metric,Value\n' + Array.from({ length: 100 }, (_, i) => 'Distance,' + i).join('\n')),
    ['/' + md]: Buffer.from('# 开始阅读\n\n' + Array.from({ length: 90 }, (_, i) => '阅读记录 ' + i).join('\n\n')),
  });
  await file(page, csv).click();
  await expect(page.locator('[data-preview-host] table')).toBeVisible();
  await file(page, md).click();
  const heading = page.getByRole('heading', { name: '开始阅读' });
  await expect(heading).toBeVisible();
  const original = await heading.elementHandle();
  const tabs = page.getByRole('tab');
  const chip = page.locator('[data-preview-tab]').filter({ hasText: csv });
  const ghost = page.locator('[data-preview-drag]');
  const unchangedReader = async (order: string[]) => {
    await expect(tabs).toHaveText(order);
    await expect(page.getByRole('tab', { selected: true })).toHaveText(md);
    await expect(page.locator('[data-preview-header]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Pin ' + csv, exact: true })).toBeVisible();
    await expect(ghost).toHaveCount(0);
    expect(await heading.evaluate((node, before) => node === before, original)).toBe(true);
    expect(Object.fromEntries(raw)).toEqual({ ['/' + csv]: 1, ['/' + md]: 1 });
  };
  const start = async (direction: 'right' | 'left') => {
    // The title's center sits left of the chip's center because of Pin and
    // Close. Mirror the actual displacement for the return trip.
    const from = await point(chip.getByText(csv, { exact: true }));
    const distance = (await point(chip, .63)).x - from.x;
    const x = from.x + (direction === 'right' ? distance : -distance);
    expect(x).toBeGreaterThan((await point(chip, 0)).x);
    expect(x).toBeLessThan((await point(chip, 1)).x);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(x, from.y, { steps: 6 });
    await expect(ghost).toHaveText(csv);
    return from;
  };
  return { csv, md, start, unchangedReader, raw, heading, original };
}

test('a short horizontal drag inside the original chip swaps its neighbour in either direction', async ({ page }) => {
  const { csv, md, start, unchangedReader } = await measurementTabs(page);
  await start('right');
  await expect(page.locator('[data-preview-drag]')).toHaveCSS('outline-style', 'none');
  await expect(page.getByRole('tab', { name: csv })).toHaveCSS('outline-style', 'none');
  // The order visible before release must match the eventual tab order.
  const fileX = async (name: string) => (await point(page.getByRole('tab', { name, exact: true }))).x;
  await expect.poll(async () => await fileX(csv) - await fileX(md)).toBeGreaterThan(0);
  await page.mouse.up();
  await unchangedReader([md, csv]);
  await start('left');
  await expect.poll(async () => await fileX(csv) - await fileX(md)).toBeLessThan(0);
  await page.mouse.up();
  await unchangedReader([csv, md]);
});

for (const ending of ['edge', 'capture loss', 'mouse release']) {
  test('a highlighted right split commits once after ' + ending, async ({ page }) => {
    const { csv, md } = await measurementTabs(page);
    const source = page.getByRole('tab', { name: md, exact: true });
    const host = page.locator('[data-preview-host]');
    const headers = page.locator('[data-preview-header]');
    const rect = (await host.boundingBox())!;
    if (ending === 'capture loss') {
      await source.evaluate(button => button.addEventListener('gotpointercapture', event => {
        button.releasePointerCapture((event as PointerEvent).pointerId);
      }, { once: true }));
    }
    if (ending === 'mouse release') {
      await page.evaluate(() => window.addEventListener('pointerup', e => e.stopImmediatePropagation(),
        { once: true, capture: true }));
    }
    await drag(page, source, host, .93);
    await expect(page.locator('[data-preview-drag]')).toHaveText(md);
    if (ending === 'edge') await page.mouse.move(rect.x + rect.width + 3, rect.y + rect.height / 2);
    await page.mouse.up();
    if (ending === 'mouse release') await page.mouse.move(rect.x + 5, rect.y + 40);
    await expect(headers).toHaveCount(2);
    await expect(headers.first().getByRole('tab')).toHaveText(csv);
    await expect(headers.last().getByRole('tab')).toHaveText(md);
    await expect(page.locator('[data-preview-drag]')).toHaveCount(0);
    await expect(host.locator('table')).toBeVisible();
    await expect(host.getByRole('heading', { name: '开始阅读' })).toBeVisible();
  });
}

test('returning to the grab point or pressing Escape cancels a short drag without activating the tab', async ({ page }) => {
  const { csv, md, start, unchangedReader } = await measurementTabs(page);
  const from = await start('right');
  await page.mouse.move(from.x, from.y, { steps: 6 });
  await page.mouse.up();
  await unchangedReader([csv, md]);
  await start('right');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await unchangedReader([csv, md]);
  await page.getByRole('tab', { name: csv }).click();
  await expect(page.locator('[data-preview-host] table')).toBeVisible();
});

async function splitMeasurements(page: Page) {
  const { csv, md, raw, heading, original, unchangedReader } = await measurementTabs(page);
  const host = page.locator('[data-preview-host]');
  const headers = page.locator('[data-preview-header]');
  const chips = page.locator('[data-preview-tab]');
  const mdTab = page.getByRole('tab', { name: md, exact: true });
  const csvTab = page.getByRole('tab', { name: csv, exact: true });
  const csvHeader = headers.filter({ has: csvTab });
  const mdHeader = headers.filter({ has: mdTab });
  const csvBody = host.locator('[data-preview-pane]').filter({ has: page.locator('table') });
  const mdBody = host.locator('[data-preview-pane]').filter({ has: heading });
  await expect(page.getByRole('tab')).toHaveText([csv, md]);
  await expect(mdTab).toHaveAttribute('aria-selected', 'true');
  const keys = () => chips.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-preview-tab')));
  const [csvId, mdId] = await keys();
  expect(csvId).toBeTruthy();
  expect(mdId).toBeTruthy();
  expect(csvId).not.toBe(mdId);

  await mouseDrag(page, await point(mdTab), await point(host, .93));
  const checkSides = async (mdOnRight: boolean) => {
    await expect(headers).toHaveCount(2);
    await expect(host.locator('[data-preview-pane]')).toHaveCount(2);
    await expect(csvHeader.getByRole('tab')).toHaveText([csv]);
    await expect(mdHeader.getByRole('tab')).toHaveText([md]);
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(2);
    await expect(mdHeader).toHaveAccessibleName(/focused/);
    await expect(csvBody).toHaveAttribute('data-preview-body', csvId!);
    await expect(mdBody).toHaveAttribute('data-preview-body', mdId!);
    await expect(csvHeader.locator('[data-preview-tab]')).toHaveAttribute('data-preview-tab', csvId!);
    await expect(mdHeader.locator('[data-preview-tab]')).toHaveAttribute('data-preview-tab', mdId!);
    expect(await heading.evaluate((node, before) => node === before, original)).toBe(true);
    expect(Object.fromEntries(raw)).toEqual({ ['/' + csv]: 1, ['/' + md]: 1 });
    // The two bodies stay in creation order in the DOM. Check their actual
    // positions independently of both DOM order and pane identifiers.
    const divider = await point(page.getByRole('separator', { name: 'Resize preview panes' }));
    for (const element of [mdHeader, mdBody]) expect((await point(element)).x > divider.x).toBe(mdOnRight);
    for (const element of [csvHeader, csvBody]) expect((await point(element)).x < divider.x).toBe(mdOnRight);
  };
  await checkSides(true);
  return { csv, md, csvHeader, csvBody, mdBody, mdTab, keys, csvId, mdId, checkSides, unchangedReader };
}

test('dragging the active Markdown tab to 93% then onto the CSV body swaps both readers and back', async ({ page }) => {
  const { csvBody, mdBody, mdTab, checkSides } = await splitMeasurements(page);
  const table = csvBody.locator('table');
  const csvScroll = table.locator('..');
  const mdScroll = mdBody.locator('.markdown').locator('..');
  const originalTable = await table.elementHandle();
  await csvScroll.evaluate(el => { el.scrollTop = 425; });
  await mdScroll.evaluate(el => { el.scrollTop = 763; });
  const checkReading = async () => {
    expect(await table.evaluate((node, before) => node === before, originalTable)).toBe(true);
    await expect.poll(() => csvScroll.evaluate(el => Math.abs(el.scrollTop - 425))).toBeLessThanOrEqual(2);
    await expect.poll(() => mdScroll.evaluate(el => Math.abs(el.scrollTop - 763))).toBeLessThanOrEqual(2);
  };
  await checkReading();
  for (const mdOnRight of [false, true]) {
    await mouseDrag(page, await point(mdTab), await point(csvBody));
    await checkSides(mdOnRight);
    await checkReading();
  }
});

test('dropping on empty space in the other tab strip merges both documents without replacing either tab', async ({ page }) => {
  const { csv, md, csvHeader, mdTab, keys, csvId, mdId, unchangedReader } = await splitMeasurements(page);
  const chipEnd = await point(csvHeader.locator('[data-preview-tab]'), 1);
  const stripEnd = await point(csvHeader.getByRole('tablist'), 1);
  expect(stripEnd.x - chipEnd.x).toBeGreaterThan(10);
  await mouseDrag(page, await point(mdTab), { x: (chipEnd.x + stripEnd.x) / 2, y: stripEnd.y });
  await unchangedReader([csv, md]);
  expect(await keys()).toEqual([csvId, mdId]);
  await expect(page.locator('[data-preview-pane]')).toHaveCount(1);
});
