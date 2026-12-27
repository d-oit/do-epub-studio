import { expect, test, type Page } from '@playwright/test';
import { loginAsReader, mockReaderApi, suppressWorkboxErrors } from './fixtures';

/**
 * Persistent-storage policy (issue #1485) exercised through the real
 * StorageQuota panel on /settings.
 *
 * The previous version dynamically imported /src/lib/offline/storage-policy.ts
 * inside page.evaluate — a dev-server module path that does not exist in the
 * built app, so all three tests failed in CI's PLAYWRIGHT_MODE=preview lane
 * ("Failed to fetch dynamically imported module"). Driving the panel keeps
 * the browser-realm and cross-engine coverage (navigator.storage is mocked
 * per scenario via addInitScript) while running against the production build,
 * and asserts the user-visible behavior instead of module return values.
 */

type StorageScenario = 'missing' | 'partial' | 'denied';

async function openSettingsWithStorageScenario(page: Page, scenario: StorageScenario) {
  suppressWorkboxErrors(page);
  await mockReaderApi(page);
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

  await loginAsReader(page);
  await page.goto('/settings');
  await expect(page.getByText('Storage', { exact: true })).toBeVisible();
}

test('handles missing storage APIs without claiming persistence', async ({ page }) => {
  await openSettingsWithStorageScenario(page, 'missing');

  // The panel surfaces the unsupported state instead of claiming persistence.
  await expect(
    page.getByText('Storage information is not available in this browser', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Request persistent storage' })).not.toBeVisible();
});

test('distinguishes quota support from missing persistence APIs', async ({ page }) => {
  await openSettingsWithStorageScenario(page, 'partial');

  // The quota estimate renders from the mocked estimate() ...
  await expect(page.getByText('12 B', { exact: true })).toBeVisible();
  await expect(page.getByText('64 B', { exact: true })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Storage usage' })).toBeVisible();
  // ... but persistence is reported unsupported and no request is offered.
  await expect(
    page.getByText('Persistent storage is not supported in this browser', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Request persistent storage' })).not.toBeVisible();
});

test('reports a denied persistence request across browser engines', async ({ page }) => {
  await openSettingsWithStorageScenario(page, 'denied');

  await expect(page.getByText('Persistent storage not yet granted', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Request persistent storage' }).click();
  await expect(
    page.getByText('Persistent storage denied — the browser may clear offline books', {
      exact: true,
    }),
  ).toBeVisible();
});
