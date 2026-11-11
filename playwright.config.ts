import { defineConfig } from '@playwright/test';

// End-to-end tests against the production build (vite preview), so prod-only problems show up.
// Uses the installed Chrome; no browser download.
export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3084', channel: 'chrome', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: { command: 'npx vite preview --port 3084 --strictPort', port: 3084, reuseExistingServer: false, timeout: 60_000 },
});
