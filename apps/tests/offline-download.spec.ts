import { expect, test } from '@playwright/test';
import { createMinimalEpub, LOGIN_RESPONSE, loginAsReader, mockReaderApi } from './fixtures';

const book = LOGIN_RESPONSE.data.book;

const loginWithOfflineDownloads = {
  ...LOGIN_RESPONSE,
  data: {
    ...LOGIN_RESPONSE.data,
    capabilities: {
      ...LOGIN_RESPONSE.data.capabilities,
      canDownloadOffline: true,
    },
  },
};

test('publishes and removes offline copies from the library', async ({ page }) => {
  await mockReaderApi(page, {
    epubBuffer: createMinimalEpub(),
    loginResponse: loginWithOfflineDownloads,
  });
  await page.route(/\/api\/books\?limit=50&offset=0$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          items: [
            {
              id: book.id,
              slug: book.slug,
              title: book.title,
              authorName: book.authorName,
              progressPercent: 0,
              progressUpdatedAt: null,
            },
          ],
          total: 1,
          page: 1,
          pageSize: 50,
          hasMore: false,
        },
      }),
    });
  });

  await loginAsReader(page, book.slug);
  await page.goto('/library');

  await page.getByRole('button', { name: 'Download for offline', exact: true }).click();
  await expect(page.getByText('Available offline')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Available offline')).toBeVisible();

  await page.getByRole('button', { name: 'Remove offline copy', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Download for offline', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Available offline')).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Download for offline', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Available offline')).toHaveCount(0);
});
