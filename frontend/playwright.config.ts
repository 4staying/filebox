import { defineConfig } from '@playwright/test';

const live = process.env.FILEBOX_TEST_STACK === 'live';

export default defineConfig({
  testDir: './e2e',
  testMatch: live ? '**/*.live.ts' : '**/*.e2e.ts',
  outputDir: '../output/playwright/workspace-tests',
  use: {
    baseURL: 'http://127.0.0.1:4186',
    channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome',
    serviceWorkers: 'block',
  },
  webServer: live ? undefined : {
    command: 'npm run dev -- --host 127.0.0.1 --port 4186 --strictPort',
    url: 'http://127.0.0.1:4186',
    timeout: 30000,
  },
});
