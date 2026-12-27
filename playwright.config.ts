import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean(process.env.CI);
const includeWebkit = process.env.PLAYWRIGHT_INCLUDE_WEBKIT === '1';
const mode = process.env.PLAYWRIGHT_MODE || 'dev';
const isPreview = mode === 'preview';
const demoPreviewUrl = process.env.E2E_DEMO_PREVIEW_URL;
const port = isPreview ? 4173 : 5173;

// Live-lane selection is env-only and MUST NOT consult process.argv: worker
// processes re-evaluate this config without the CLI argv, so argv-based
// detection makes the project set differ between dispatcher and workers
// ("Project not found in the worker process"). Environment is inherited and
// therefore deterministic. In the live lane only the live project is defined,
// so selecting the lane is implicit (E2E-02).
//
// Every live test drives the public demo on the advertised Render origin
// (GOAP-314): the lane defaults to that origin and uses the documented public
// demo accounts, so no deployment secrets are required. E2E_LIVE_URL overrides
// the origin.
const liveUrl = process.env.E2E_LIVE_URL || 'https://do-epub-studio.onrender.com';
const isLiveLane =
  Boolean(process.env.E2E_LIVE_URL) || process.env.PLAYWRIGHT_PROJECT === 'live-demo';

const LOCAL_MOCK_TEST_IGNORE = [
  '**/demo-live.spec.ts',
  '**/demo-live-viewports.spec.ts',
  '**/demo-preview.spec.ts',
];
export default defineConfig({
  testDir: './apps',
  testMatch: ['**/*.spec.ts'],
  testIgnore: LOCAL_MOCK_TEST_IGNORE,
  // Generates the gitignored capability-corpus .epub fixtures once in the
  // dispatcher before workers spawn (binary fixtures are never tracked).
  globalSetup: './apps/tests/global-setup.ts',
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 2 : undefined,
  outputDir: 'test-results/playwright',
  reporter: isCI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
    testIdAttribute: 'data-testid',
    // Disable the service worker so route mocks can intercept API
    // requests consistently across browsers (Chromium, Firefox, and
    // WebKit all handle SW interception differently; this normalizes).
    serviceWorkers: 'block',
  },
  // The live lane targets a remote deployment; never start (or accidentally
  // receive traffic on) a local dev server there (E2E-02).
  webServer:
    isLiveLane || demoPreviewUrl
      ? undefined
      : {
          command: isPreview
            ? `pnpm --filter @do-epub-studio/web preview --host 127.0.0.1 --port ${port}`
            : `pnpm --filter @do-epub-studio/web dev --host 127.0.0.1 --port ${port}`,
          url: `http://127.0.0.1:${port}`,
          reuseExistingServer: !isCI,
          timeout: 120_000,
          env: {
            // Enable client telemetry at info level so E2E tests can wait for
            // `reader.progress_loaded` and similar events. Production deploys
            // keep the default warn level via VITE_LOG_LEVEL.
            VITE_LOG_LEVEL: 'info',
          },
        },
  projects: demoPreviewUrl
    ? [
        {
          name: 'demo-preview',
          use: { ...devices['Desktop Chrome'], baseURL: demoPreviewUrl },
          testMatch: ['**/demo-preview.spec.ts'],
          testIgnore: [],
        },
      ]
    : isLiveLane
      ? [
          {
            name: 'live-demo',
            use: {
              ...devices['Desktop Chrome'],
              baseURL: liveUrl,
            },
            testMatch: ['**/demo-live.spec.ts', '**/demo-live-viewports.spec.ts'],
            testIgnore: [],
          },
        ]
      : [
          {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
            testIgnore: LOCAL_MOCK_TEST_IGNORE,
            grepInvert: /@pwa/,
          },
          {
            name: 'firefox',
            use: { ...devices['Desktop Firefox'] },
            testIgnore: LOCAL_MOCK_TEST_IGNORE,
            grepInvert: /@pwa/,
          },
          ...(includeWebkit
            ? [
                {
                  name: 'webkit',
                  use: { ...devices['Desktop Safari'] },
                  testIgnore: LOCAL_MOCK_TEST_IGNORE,
                  grepInvert: /@pwa/,
                },
              ]
            : []),
          {
            name: 'iphone',
            use: { ...devices['iPhone 15'] },
            testIgnore: LOCAL_MOCK_TEST_IGNORE,
            grep: /@mobile/,
            grepInvert: /@pwa/,
          },
          {
            name: 'pixel',
            use: { ...devices['Pixel 7'] },
            testIgnore: LOCAL_MOCK_TEST_IGNORE,
            grep: /@mobile/,
            grepInvert: /@pwa/,
          },
          {
            name: 'pwa-chromium',
            use: {
              ...devices['Desktop Chrome'],
              serviceWorkers: 'allow' as const,
            },
            testIgnore: LOCAL_MOCK_TEST_IGNORE,
            grep: /@pwa/,
          },
        ],
});
