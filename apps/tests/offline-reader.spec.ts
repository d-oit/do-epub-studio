import { test, expect } from '@playwright/test';
import { loginAsReader, mockReaderApi, waitForServiceWorkerActivation } from './fixtures';
import {
  EPUB_BUFFER,
  EPUB_URL,
  LOGIN_RESPONSE,
  TEST_USER,
  getChapterText,
} from './offline-reader-helpers';

// ---------------------------------------------------------------------------
// Offline reader: cached chapter rendering and network status
// ---------------------------------------------------------------------------

test.describe('Offline reader', () => {
  test.beforeEach(async ({ page, context }) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log(`PAGE ERROR: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      console.log(`PAGE UNCAUGHT ERROR: ${err.message}`);
    });
    await mockReaderApi(context, {
      bookSlug: TEST_USER.bookSlug,
      epubUrl: EPUB_URL,
      epubBuffer: EPUB_BUFFER,
      loginResponse: LOGIN_RESPONSE,
    });
  });

  test('@mobile @pwa offline reload renders the cached chapter and survives reconnect', async ({
    page,
    context,
  }) => {
    await loginAsReader(page, TEST_USER.bookSlug);

    await expect
      .poll(() => getChapterText(page), { timeout: 30_000 })
      .toContain('OFFLINE TEST CONTENT');

    await waitForServiceWorkerActivation(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            try {
              await navigator.serviceWorker.ready;
            } catch {
              return false;
            }
            return Boolean(navigator.serviceWorker.controller);
          }),
        { timeout: 15_000, message: 'Service Worker must control the page in pwa-chromium' },
      )
      .toBe(true);

    await page.evaluate(
      async ({ url, bytes }) => {
        const cache = await caches.open('external-assets');
        await cache.put(
          url,
          new Response(new Uint8Array(bytes), {
            headers: { 'Content-Type': 'application/epub+zip' },
          }),
        );
      },
      { url: EPUB_URL, bytes: Array.from(EPUB_BUFFER) },
    );

    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });

    await expect
      .poll(() => getChapterText(page), { timeout: 30_000 })
      .toContain('OFFLINE TEST CONTENT');
    await expect(page.getByText(/Failed to load book/)).toHaveCount(0);

    const contentsButton = page.getByRole('button', { name: 'Contents' });
    await contentsButton.focus();
    await contentsButton.press('Enter');
    await expect(page.getByRole('heading', { name: 'Contents' })).toBeVisible();

    await context.setOffline(false);

    await expect
      .poll(() => getChapterText(page), { timeout: 15_000 })
      .toContain('OFFLINE TEST CONTENT');
  });

  test('@mobile @pwa detects offline/online status transitions', async ({ page, context }) => {
    await loginAsReader(page, TEST_USER.bookSlug);

    const initialOnline = await page.evaluate(() => navigator.onLine);
    expect(initialOnline).toBe(true);

    await context.setOffline(true);
    await page.waitForTimeout(500);

    const isOffline = await page.evaluate(() => navigator.onLine);
    expect(isOffline).toBe(false);

    const bodyOk = await page
      .locator('body')
      .isVisible()
      .catch(() => false);
    expect(bodyOk).toBe(true);

    await context.setOffline(false);
    await page.waitForTimeout(500);

    const backOnline = await page.evaluate(() => navigator.onLine);
    expect(backOnline).toBe(true);
  });

  test('@mobile @pwa serves cached API responses while offline (NetworkFirst strategy)', async ({
    page,
    context,
  }) => {
    await loginAsReader(page, TEST_USER.bookSlug);

    await waitForServiceWorkerActivation(page);
    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            try {
              await Promise.race([
                navigator.serviceWorker.ready,
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
              ]);
              return Boolean(navigator.serviceWorker.controller);
            } catch {
              return false;
            }
          }),
        {
          timeout: 15_000,
          message: 'Service Worker must be active and controlling the page in pwa-chromium',
        },
      )
      .toBe(true);
    await page.evaluate(async () => {
      const cache = await caches.open('api-responses');
      await cache.put(
        '/api/books/offline-test-cached',
        new Response(JSON.stringify({ ok: true, data: { value: 'cached-offline-data' } }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await context.setOffline(true);
    await page.waitForTimeout(300);

    const cachedResult = await page.evaluate(async () => {
      try {
        const res = await fetch('/api/books/offline-test-cached');
        const data = (await res.json()) as { data?: { value?: string } };
        return { ok: true, value: data.data?.value ?? null };
      } catch {
        return { ok: false, value: null };
      }
    });

    expect(cachedResult.ok).toBe(true);
    expect(cachedResult.value).toBe('cached-offline-data');

    const inCache = await page.evaluate(async () => {
      const keys = await caches.keys();
      for (const key of keys) {
        const cache = await caches.open(key);
        const match = await cache.match('/api/books/offline-test-cached');
        if (match) return true;
      }
      return false;
    });
    expect(inCache).toBe(true);

    await context.setOffline(false);
  });
});
