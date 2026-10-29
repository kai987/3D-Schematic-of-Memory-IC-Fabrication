import { defineConfig } from '@playwright/test';

const port = Number(process.env.FAB_E2E_PORT ?? 4183);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('FAB_E2E_PORT must be a valid TCP port');
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL,
    browserName: 'chromium',
    acceptDownloads: true,
    reducedMotion: 'reduce',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Exercise actual WebGL in CI even when a hardware GPU is unavailable.
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  projects: [
    { name: 'desktop-chromium', use: { viewport: { width: 1536, height: 1024 }, deviceScaleFactor: 1 } },
    { name: 'mobile-chromium', grepInvert: /@desktop/u, use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
  ],
  // Build separately first: this suite checks the production bundle, not HMR.
  webServer: {
    command: `npm run preview -- --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
