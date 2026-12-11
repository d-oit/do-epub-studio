import { test, expect, type Page } from '@playwright/test';
import { loginAsReader, mockReaderApi } from './fixtures';

type StorageState = 'persistence-unsupported' | 'persistence-denied';

async function setStorageApiState(page: Page, state: StorageState) {
  await page.addInitScript((apiState) => {
    const storage: {
      estimate: () => Promise<{ usage: number; quota: number }>;
      persisted?: () => Promise<boolean>;
      persist?: () => Promise<boolean>;
    } = {
      estimate: () => Promise.resolve({ usage: 1024, quota: 1024 * 1024 }),
    };

    if (apiState === 'persistence-denied') {
      storage.persisted = () => Promise.resolve(false);
      storage.persist = () => Promise.resolve(false);
    }

    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: storage,
    });
  }, state);
}

async function openSettings(page: Page, state: StorageState) {
  await setStorageApiState(page, state);
  await mockReaderApi(page);
  await loginAsReader(page);
  await page.goto('/settings');
}

test.describe('Persistent storage browser compatibility', () => {
  test('shows unsupported persistence without hiding quota data', async ({ page }) => {
    await openSettings(page, 'persistence-unsupported');

    await expect(page.getByRole('progressbar')).toBeVisible();
    await expect(
      page.getByText('Persistent storage is not supported in this browser'),
    ).toBeVisible();
  });

  test('explains a denied persistence request', async ({ page }) => {
    await openSettings(page, 'persistence-denied');

    await expect(page.getByText('Persistent storage not yet granted')).toBeVisible();
    await page.getByRole('button', { name: 'Request persistent storage' }).click();
    await expect(
      page.getByText('Persistent storage denied — the browser may clear offline books'),
    ).toBeVisible();
  });
});
