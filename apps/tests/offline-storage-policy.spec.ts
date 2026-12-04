import { expect, test, type Page } from '@playwright/test';

type StorageScenario = 'missing' | 'partial' | 'denied';

async function openWithStorageScenario(page: Page, scenario: StorageScenario) {
  await page.addInitScript((selectedScenario) => {
    const storage =
      selectedScenario === 'missing'
        ? undefined
        : selectedScenario === 'partial'
          ? { estimate: () => Promise.resolve({ usage: 12, quota: 64 }) }
          : {
              estimate: () => Promise.resolve({ usage: 12, quota: 64 }),
              persisted: () => Promise.resolve(false),
              persist: () => Promise.resolve(false),
            };

    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: storage,
    });
  }, scenario);

  await page.goto('/login');
}

async function readStoragePolicy(page: Page) {
  return page.evaluate(async () => {
    const moduleUrl = new URL('/src/lib/offline/storage-policy.ts', window.location.href);
    // Import in the browser realm under each Playwright engine; a static test
    // import would exercise the policy in Node instead.
    const policy = await import(moduleUrl.href);
    const [estimate, status, request] = await Promise.all([
      policy.getStorageEstimate(),
      policy.getPersistentStorageStatus(),
      policy.requestPersistentStorage(),
    ]);

    return { estimate, status, request };
  });
}

test('handles missing storage APIs without claiming persistence', async ({ page }) => {
  await openWithStorageScenario(page, 'missing');

  await expect
    .poll(() => readStoragePolicy(page))
    .toEqual({
      estimate: null,
      status: { supported: false, persisted: false, denied: false },
      request: { supported: false, persisted: false, denied: false },
    });
});

test('distinguishes quota support from missing persistence APIs', async ({ page }) => {
  await openWithStorageScenario(page, 'partial');

  await expect
    .poll(() => readStoragePolicy(page))
    .toEqual({
      estimate: { usage: 12, quota: 64 },
      status: { supported: false, persisted: false, denied: false },
      request: { supported: false, persisted: false, denied: false },
    });
});

test('reports a denied persistence request across browser engines', async ({ page }) => {
  await openWithStorageScenario(page, 'denied');

  await expect
    .poll(() => readStoragePolicy(page))
    .toEqual({
      estimate: { usage: 12, quota: 64 },
      status: { supported: true, persisted: false, denied: false },
      request: { supported: true, persisted: false, denied: true },
    });
});
