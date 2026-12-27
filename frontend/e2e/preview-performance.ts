/// <reference lib="dom" />
// Optional production probe. Run from frontend with Node 22.18+ after vite build:
// node e2e/preview-performance.ts [dist]
import { chromium, expect, type Browser } from '@playwright/test';
import { preview } from 'vite';
import { file, sampleFiles, serveFiles } from './preview-fixtures.ts';

const content = ('A plain paragraph. '.repeat(54) + '\n\n').repeat(100);
const doc = (title: string) => Buffer.from(('# ' + title + '\n\n' + content).slice(0, 100 * 1024));
const port = Number(process.env.PLAYWRIGHT_PORT ?? 4187);
const server = await preview({
  configFile: false, build: { outDir: process.argv[2] ?? 'dist' },
  preview: { host: '127.0.0.1', port, strictPort: true },
});
try {
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome',
    args: process.env.PREVIEW_STRESS ? ['--enable-precise-memory-info'] : [],
  });
  try {
    if (process.env.PREVIEW_STRESS) await stress(browser);
    else for (const ext of ['md', 'pdf']) {
      const page = await browser.newPage({
        viewport: { width: 1600, height: 850 }, serviceWorkers: 'block',
        baseURL: 'http://127.0.0.1:' + port,
      });
      const calls = await serveFiles(page, undefined, { '/a.md': doc('A'), '/b.md': doc('B') });
      for (const name of ['a.' + ext, 'b.' + ext]) {
        await file(page, name).click();
        const pane = page.locator('[data-preview-pane], [data-preview-slot="active"]');
        if (ext === 'md') {
          await pane.locator('.markdown').evaluate(el => { el.parentElement!.scrollTop = 1753; });
        } else {
          await expect(pane.locator('[data-page-num="1"] canvas')).toBeVisible();
        }
      }
      if (ext === 'pdf') {
        for (const file of ['a.pdf', 'b.pdf']) await page.getByLabel('Pin ' + file, { exact: true }).click();
      }
      const samples: { feedback: number; ready: number; error: number }[] = [];
      for (let i = 0; i < 55; i++) {
        if (i === 5) {
          calls.raw.clear();
          calls.stat.clear();
        }
        const result = await page.evaluate(async ({ base, ext }) => {
          const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          const name = base + '.' + ext;
          const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
            .find(el => el.textContent?.includes(name))!;
          const path = '[aria-label="Show containing folder for /' + name + '"]';
          await frame();
          const start = performance.now();
          tab.click();
          let feedback = 0;
          for (let k = 0; k < 180; k++) {
            await frame();
            if (tab.getAttribute('aria-selected') !== 'true' || !document.querySelector(path)) continue;
            const pane = document.querySelector('[data-preview-pane], [data-preview-slot="active"]');
            if (!pane?.getBoundingClientRect().height) continue;
            feedback ||= performance.now() - start;
            const md = pane.querySelector('.markdown');
            const body = ext === 'pdf' ? pane.querySelector('[data-page-num="1"] canvas')
              : md?.querySelector('h1')?.textContent === base.toUpperCase() ? md : undefined;
            if (body?.getBoundingClientRect().height) {
              return {
                feedback, ready: performance.now() - start,
                error: md ? Math.abs(1753 - md.parentElement!.scrollTop) : 0,
              };
            }
          }
          throw Error('Preview did not become ready');
        }, { base: i % 2 ? 'b' : 'a', ext });
        if (i >= 5) samples.push(result);
      }
      const stats = (field: 'feedback' | 'ready') => {
        const ms = samples.map(sample => sample[field]).sort((a, b) => a - b);
        return [Math.round((ms[24] + ms[25]) * 5) / 10, Math.round(ms[47] * 10) / 10];
      };
      const sum = (map: Map<string, number>) => Array.from(map.values()).reduce((x, y) => x + y, 0);
      console.log(JSON.stringify({
        browser: browser.version(), ext, samples: samples.length,
        feedbackMs: stats('feedback'), bodyMs: stats('ready'),
        maxError: Math.max(...samples.map(s => s.error)), stat: sum(calls.stat), raw: sum(calls.raw),
      }));
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}

async function stress(browser: Browser) {
  const page = await browser.newPage({
    viewport: { width: 1600, height: 850 }, serviceWorkers: 'block', baseURL: 'http://127.0.0.1:' + port,
  });
  await page.addInitScript(() => {
    const imageUrls = new Set<string>();
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = object => {
      const url = create(object);
      if (object instanceof Blob && object.type.startsWith('image/')) imageUrls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => {
      imageUrls.delete(url);
      revoke(url);
    };
    Object.assign(window, { countPreviewImages: () => imageUrls.size });
  });
  const fixtures = ['/a.pdf', '/m.md', '/t.csv', '/code.py', '/i.svg'];
  const docs = Array.from({ length: 20 }, (_, i) => {
    const path = fixtures[i % fixtures.length];
    return { name: String(i).padStart(2, '0') + '-' + path.slice(1), data: sampleFiles[path] };
  });
  const calls = await serveFiles(page, undefined, Object.fromEntries(docs.map(d => ['/' + d.name, d.data])));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const rounds = process.env.PREVIEW_STRESS === '6' ? 6 : 3;
  for (let round = 1; round <= rounds; round++) {
    calls.raw.clear();
    for (const { name } of docs) {
      await file(page, name).click();
      await expect(page.locator('[data-preview-pane]').locator(
        '[data-page-num="1"] canvas, .markdown, table, .monaco-editor, img[src]',
      ).first()).toBeVisible({ timeout: 15_000 });
      if (name.endsWith('.pdf')) {
        await page.getByTitle('Tab actions', { exact: true }).click();
        await page.getByRole('menuitem', { name: 'Pin tab', exact: true }).click();
      }
    }
    await expect(page.getByRole('tab')).toHaveCount(20);
    const parked = await page.evaluate(async () => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      let max = 0;
      for (let i = 0; i < 100; i++) {
        const tab = document.querySelectorAll<HTMLElement>('[role="tab"]')[i % 20];
        const previous = document.querySelector('[data-preview-pane]');
        tab.click();
        for (let k = 0; ; k++) {
          if (k > 180) throw Error('Viewer not ready for switch ' + i);
          await frame();
          const pane = document.querySelector('[data-preview-pane]');
          if (!pane || pane === previous || tab.getAttribute('aria-selected') !== 'true') continue;
          const body = pane.querySelector('[data-page-num="1"] canvas, .markdown, table, .monaco-editor, img[src]');
          if (body?.getBoundingClientRect().height) break;
        }
        max = Math.max(max, document.querySelectorAll('[data-preview-body][inert]').length);
      }
      return max;
    });
    expect(parked).toBeLessThanOrEqual(3);
    for (const { name } of docs.filter(d => d.name.endsWith('.pdf'))) {
      await page.getByLabel('Unpin ' + name, { exact: true }).click();
    }
    await page.getByTitle('Tab actions', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Close unpinned tabs' }).click();
    await expect(page.locator('[data-preview-body], canvas, .monaco-editor')).toHaveCount(0);
    await page.requestGC();
    // Give scheduled model disposal and DOM cleanup one more paint cycle.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    await page.requestGC();
    const remaining = await page.evaluate(() => ({
      urls: Reflect.get(window, 'countPreviewImages')(),
      usedJSHeap: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize,
    }));
    const raw = Array.from(calls.raw.values()).reduce((a, b) => a + b, 0);
    console.log(JSON.stringify({ round, raw, parked, ...remaining, errors }));
    expect(remaining.urls).toBe(0);
    expect(errors).toEqual([]);
  }
  await page.close();
}
