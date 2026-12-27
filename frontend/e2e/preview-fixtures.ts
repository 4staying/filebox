import type { Page } from '@playwright/test';

// Standard PDF with a short vector drawing on every page. Different portrait
// and landscape dimensions force the viewer to correct its A4 placeholders.
function makePdf(count: number) {
  const drawing = '30 30 100 50 re S\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => (i + 4) + ' 0 R').join(' ')}] >>`,
    `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`,
    ...Array.from({ length: count }, (_, i) =>
      `<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 ${i % 3 ? '600 800' : '750 500'}] /Contents 3 0 R >>`),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((value, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const end = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`;
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${end}\n%%EOF\n`);
}

const pdf = makePdf(42);
export const sampleFiles: Record<string, Buffer> = {
  '/a.pdf': pdf, '/b.pdf': pdf, '/c.pdf': pdf, '/d.pdf': pdf,
  '/m.md': Buffer.from(Array.from({ length: 150 }, (_, i) =>
    '## Heading ' + i + '\n\n' + 'An example paragraph. '.repeat(5)).join('\n\n')),
  '/i.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="500" height="500"/></svg>'),
  '/t.csv': Buffer.from(Array.from({ length: 160 }, (_, i) =>
    Array.from({ length: 42 }, (_, j) => `column ${j} row ${i}`).join(',')).join('\n')),
  '/code.py': Buffer.from(Array.from({ length: 3600 }, (_, i) => 'find_me_' + (i + 1)).join('\n')),
};

export async function serveFiles(page: Page, holdPdf?: Promise<void>, extra?: Record<string, Buffer>) {
  const files = { ...sampleFiles, ...extra };
  const calls = { stat: new Map<string, number>(), raw: new Map<string, number>() };
  const entry = (path: string) => ({
    path, name: path.slice(1), size: files[path]?.length,
    entry_type: 'file', denied: false, modified: '2025-01-01T00:00:00Z',
  });
  await page.addInitScript(() => localStorage.setItem('filebox.lastAgent', 'a'));
  await page.route('/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.searchParams.get('path') ?? '';
    switch (url.pathname) {
      case '/api/health':
        return route.fulfill({ json: { hub: { cookie_suffix: '12345678' } } });
      case '/api/agents':
        return route.fulfill({ headers: { 'x-filebox-workspace-scope': 'a'.repeat(64) }, json: [{
          id: 'a', name: 'Test', status: 'online', collections: [], rtt_ms: null,
          capabilities: {}, roots: [{ name: 'data', enabled: true, path_display: '/', pinned_folders: [] }],
        }] });
      case '/api/access-tokens':
        return route.fulfill({ json: { token: 'test', expires_in_sec: 1800 } });
      case '/api/events':
        await page.waitForEvent('close', { timeout: 0 });
        return;
      case '/api/fs/list':
        return route.fulfill({ json: { items: Object.keys(files).map(entry), next_cursor: null } });
      case '/api/fs/stat':
        calls.stat.set(path, (calls.stat.get(path) ?? 0) + 1);
        return route.fulfill({ json: { stat: entry(path) } });
      case '/api/file/raw': {
        calls.raw.set(path, (calls.raw.get(path) ?? 0) + 1);
        if (path === '/a.pdf') await holdPdf;
        const contentType = path.endsWith('.pdf') ? 'application/pdf'
          : path.endsWith('.svg') ? 'image/svg+xml' : 'text/plain';
        return route.fulfill({ body: files[path], contentType });
      }
      case '/api/agents/a/workspace-search':
        return route.fulfill({ json: { result: {
          hits: [120, 3286, 8000].map(line => ({ root: 'data', path: '/code.py', line, context: [] })),
          scanned: 1, truncated: false,
        } } });
      default: return route.abort();
    }
  });
  await page.goto('/');
  return calls;
}

export const file = (page: Page, name: string) => page.getByTitle('/' + name, { exact: true }).first();
