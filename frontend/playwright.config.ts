import { defineConfig } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT ?? 4186);
const production = process.env.FILEBOX_TEST_STACK === 'production';
const webkit = process.env.PLAYWRIGHT_CHANNEL === 'webkit';
const live = process.env.FILEBOX_TEST_STACK === 'live';

export default defineConfig({
  testDir: './e2e',
  testMatch: live ? '**/*.live.ts' : '**/*.e2e.ts',
  outputDir: '../output/playwright/workspace-tests',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: webkit ? 'webkit' : 'chromium',
    channel: webkit ? undefined : process.env.PLAYWRIGHT_CHANNEL ?? 'chrome',
    serviceWorkers: 'block',
  },
  webServer: live ? undefined : {
    command: `npm run ${production ? 'preview' : 'dev'} -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    timeout: 30000,
  },
});
