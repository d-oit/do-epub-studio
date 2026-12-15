import { test, expect, type Page } from '@playwright/test';
import { createMinimalEpub, mockReaderApi, loginAsReader, suppressWorkboxErrors } from './fixtures';

// ---------------------------------------------------------------------------
// Storage settings (issue #1615): cache cleanup vs. local data reset
// ---------------------------------------------------------------------------

const TEST_USER = {
  email: 'reader@example.com',
  password: process.env.TEST_PASSWORD || 'test-password',
  bookSlug: 'offline-test',
};

const LOGIN_RESPONSE = {
  ok: true,
  data: {
    sessionToken: 'storage-session-token',
    book: {
      id: 'book-offline',
      slug: TEST_USER.bookSlug,
      title: 'Offline Test Book',
      authorName: 'Test Author',
    },
    capabilities: {
      canRead: true,
      canComment: true,
      canHighlight: true,
      canBookmark: true,
      canDownloadOffline: true,
      canExportNotes: true,
      canManageAccess: false,
    },
  },
};

const EPUB_BUFFER = createMinimalEpub(
  [
    {
      id: 'c1',
      href: 'chapter1.xhtml',
      title: 'Chapter 1',
      body: '<p>STORAGE TEST CONTENT.</p>',
    },
  ],
  { title: 'Offline Test Book', identifier: 'urn:uuid:offline-test-book' },
);

const EPUB_URL = 'http://127.0.0.1:0/test/storage-test.epub';

const DISPOSABLE_CACHES = ['images', 'book-content', 'api-responses', 'external-assets'];
const PROTECTED_CACHES = [
  'workbox-precache-probe',
  'dl/storage-probe-book',
  'dl-staging/storage-probe/attempt-1',
  'e2e-unknown-cache',
];

async function seedCaches(page: Page): Promise<void> {
  await page.evaluate(
    async ({ disposable, protected: protectedNames }) => {
      for (const name of [...disposable, ...protectedNames]) {
        const cache = await caches.open(name);
        await cache.put('/storage-probe', new Response('probe'));
      }
    },
    { disposable: DISPOSABLE_CACHES, protected: PROTECTED_CACHES },
  );
}

async function cacheNames(page: Page): Promise<string[]> {
  return page.evaluate(() => caches.keys());
}

test.describe('Storage settings', () => {
  test.beforeEach(async ({ page, context }) => {
    suppressWorkboxErrors(page);
    await mockReaderApi(context, {
      bookSlug: TEST_USER.bookSlug,
      epubUrl: EPUB_URL,
      epubBuffer: EPUB_BUFFER,
      loginResponse: LOGIN_RESPONSE,
    });
  });

  test('@pwa clear cached data removes disposable caches and keeps books and unknown caches', async ({
    page,
  }) => {
    await loginAsReader(page, TEST_USER.bookSlug);
    await page.goto('/settings');
    await expect(page.getByText('Storage', { exact: true })).toBeVisible();

    await seedCaches(page);
    const seeded = await cacheNames(page);
    for (const name of [...DISPOSABLE_CACHES, ...PROTECTED_CACHES]) {
      expect(seeded).toContain(name);
    }

    await page.getByRole('button', { name: 'Clear cached data' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Clear cached data' }).click();

    await expect(page.getByText('Cached data cleared successfully', { exact: true })).toBeVisible({
      timeout: 15000,
    });

    const after = await cacheNames(page);
    for (const name of DISPOSABLE_CACHES) {
      expect(after, `${name} is disposable and must be removed`).not.toContain(name);
    }
    for (const name of PROTECTED_CACHES) {
      expect(after, `${name} must survive the cache cleanup`).toContain(name);
    }
  });

  test('@pwa clear cached data never deletes the offline database', async ({ page }) => {
    await loginAsReader(page, TEST_USER.bookSlug);
    await page.goto('/settings');
    await expect(page.getByText('Storage', { exact: true })).toBeVisible();

    await seedCaches(page);

    await page.getByRole('button', { name: 'Clear cached data' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Clear cached data' }).click();
    await expect(page.getByText('Cached data cleared successfully', { exact: true })).toBeVisible({
      timeout: 15000,
    });

    const dbNames = await page.evaluate(() => indexedDB.databases());
    expect(dbNames.map((d) => d.name)).toContain('do-epub-studio');
  });

  test('@pwa reset local reading data requires an explicit confirmation and can be cancelled', async ({
    page,
  }) => {
    await loginAsReader(page, TEST_USER.bookSlug);
    await page.goto('/settings');
    await expect(page.getByText('Storage', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Reset local reading data' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // The destructive confirmation discloses pending unsynced work.
    await expect(dialog.getByText(/annotations, reading progress, unsynced changes/)).toBeVisible();

    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).not.toBeVisible();

    // Nothing was wiped: the owned database still exists.
    const dbNames = await page.evaluate(() => indexedDB.databases());
    expect(dbNames.map((d) => d.name)).toContain('do-epub-studio');
  });
});
