import { test, expect } from '@playwright/test';
import {
  createMinimalEpub,
  loginAsReader,
  mockReaderApi,
  waitForServiceWorkerActivation,
} from './fixtures';
import {
  BOOK_FILE_CACHE_PATH,
  BOOK_SLUG,
  BOOK_TITLE,
  CHAPTER_MARKER,
  EPUB_PATH,
  LOGIN_RESPONSE,
  seedDeviceRows,
  tolerateExpectedTeardownErrors,
} from './logout-teardown-helpers';
import {
  clickVisibleSignOut,
  readBookContentCacheState,
  readReaderFrameText,
  readSeededRowPresence,
  readStoreCounts,
  seedBookContentCache,
} from './logout-teardown-assertions';

// ---------------------------------------------------------------------------
// S1 (GOAP-1002) — offline revisit after sign-out cannot recover cached book (@pwa)
// ---------------------------------------------------------------------------

const EPUB_BUFFER = createMinimalEpub(
  [
    {
      id: 'c1',
      href: 'chapter1.xhtml',
      title: 'Chapter 1',
      body: `<p>${CHAPTER_MARKER}</p>`,
    },
  ],
  { title: BOOK_TITLE, identifier: 'urn:uuid:logout-teardown-book' },
);

test.describe('S1 reader sign-out offline revisit (GOAP-1002)', () => {
  test.beforeEach(async ({ page }) => {
    tolerateExpectedTeardownErrors(page);
    await mockReaderApi(page, {
      bookSlug: BOOK_SLUG,
      epubUrl: EPUB_PATH,
      epubBuffer: EPUB_BUFFER,
      loginResponse: LOGIN_RESPONSE,
    });
  });

  test('@pwa offline revisit after sign-out cannot recover the cached book', async ({
    page,
    context,
  }) => {
    await loginAsReader(page, BOOK_SLUG);

    await expect
      .poll(() => readReaderFrameText(page), {
        timeout: 30000,
        message: 'The reader must render the book before sign-out',
      })
      .toContain(CHAPTER_MARKER);

    await expect
      .poll(async () => (await readStoreCounts(page)).bookFiles, {
        timeout: 20000,
        message: 'The app must cache the signed book-file URL before sign-out',
      })
      .toBeGreaterThanOrEqual(1);

    await seedDeviceRows(page);
    expect(await readSeededRowPresence(page)).toEqual({
      annotations: 1,
      readingInsights: 1,
      feedbackDrafts: 1,
      bookFiles: 1,
    });
    await seedBookContentCache(page, EPUB_BUFFER);
    expect(await readBookContentCacheState(page)).toEqual({
      cacheExists: true,
      entryFound: true,
    });

    await clickVisibleSignOut(page);
    await expect(page).toHaveURL(/\/login/, { timeout: 20000 });

    await expect
      .poll(async () => readSeededRowPresence(page), {
        timeout: 20000,
        message: 'The seeded device-local rows must be gone after sign-out',
      })
      .toEqual({
        annotations: 0,
        readingInsights: 0,
        feedbackDrafts: 0,
        bookFiles: 0,
      });
    await expect
      .poll(async () => readStoreCounts(page), {
        timeout: 20000,
        message: 'The device-local stores must be empty after sign-out',
      })
      .toEqual({
        annotations: 0,
        readingInsights: 0,
        feedbackDrafts: 0,
        bookFiles: 0,
      });
    await expect
      .poll(async () => readBookContentCacheState(page), {
        timeout: 20000,
        message: 'The book-content cache must be deleted after sign-out',
      })
      .toEqual({ cacheExists: false, entryFound: false });

    await waitForServiceWorkerActivation(page);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect
      .poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
        timeout: 30000,
        message: 'Service Worker must control the page in pwa-chromium',
      })
      .toBe(true);

    await context.setOffline(true);
    await page.goto(`/read/${BOOK_SLUG}`);

    await expect(page).toHaveURL(/\/login/, { timeout: 20000 });
    await expect(page.locator('[data-epub-content-host]')).toHaveCount(0);
    expect(await readReaderFrameText(page)).not.toContain(CHAPTER_MARKER);
    await expect(page.locator('body')).not.toContainText(BOOK_TITLE);

    const swDelivery = await page.evaluate(
      async ({ url, bytes }) => {
        const seeded = new Uint8Array(bytes);
        try {
          const response = await fetch(url);
          const received = new Uint8Array(await response.arrayBuffer());
          const identical =
            received.length === seeded.length &&
            received.every((byte, index) => byte === seeded[index]);
          return { failed: false, identical };
        } catch {
          return { failed: true, identical: false };
        }
      },
      { url: BOOK_FILE_CACHE_PATH, bytes: Array.from(EPUB_BUFFER) },
    );
    expect(
      swDelivery.identical,
      'the purged book-content entry must not be served offline after sign-out',
    ).toBe(false);

    await context.setOffline(false);
  });
});
