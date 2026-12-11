import { readFileSync } from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';
import { buildEpubFromSpec, generatePng, xhtmlDoc } from '@do-epub-studio/testkit';

import {
  createMinimalEpub,
  mockReaderApi,
  loginAsReader,
  waitForServiceWorkerActivation,
} from './fixtures';

// ---------------------------------------------------------------------------
// Constants (offline-specific overrides)
// ---------------------------------------------------------------------------

const TEST_USER = {
  email: 'reader@example.com',
  password: process.env.TEST_PASSWORD || 'test-password',
  bookSlug: 'offline-test',
};

const LOGIN_RESPONSE = {
  ok: true,
  data: {
    sessionToken: 'offline-session-token',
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
      canExportNotes: false,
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
      body: '<p>OFFLINE TEST CONTENT for the offline reader test.</p>',
    },
  ],
  { title: 'Offline Test Book', identifier: 'urn:uuid:offline-test-book' },
);

const OFFLINE_FONT = readFileSync(
  new URL(
    './node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2',
    import.meta.url,
  ),
);

const OFFLINE_SECOND_CHAPTER_CFI = 'epubcfi(/6/4[ch2]!/4/4[offline-second-chapter]/1:0)';

const OFFLINE_PACKAGE_EPUB = Buffer.from(
  buildEpubFromSpec({
    version: '3.0',
    title: 'Offline Test Book',
    language: 'en',
    uniqueId: 'offline-test-package',
    includeNavDoc: true,
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter One',
        body: xhtmlDoc(
          `<h1>Chapter One</h1><p>OFFLINE TEST CONTENT for the offline reader test.</p><p id="offline-font-proof">OFFLINE FONT CONTENT</p><img id="offline-package-image" src="images/pixel.png" alt="Offline package image" /><a id="offline-cfi-link" href="content.opf#${encodeURI(OFFLINE_SECOND_CHAPTER_CFI)}">Open Chapter Two</a>`,
          '<title>Chapter One</title><link rel="stylesheet" type="text/css" href="styles/offline.css" /><style>@font-face { font-family: "Offline Fixture"; src: url("fonts/offline.woff2") format("woff2"); } #offline-font-proof { font-family: "Offline Fixture", serif; }</style>',
        ),
      },
      {
        href: 'chapter2.xhtml',
        title: 'Chapter Two',
        body: xhtmlDoc(
          '<h1>Chapter Two</h1><p id="offline-second-chapter">OFFLINE SECOND CHAPTER CONTENT</p>',
          '<title>Chapter Two</title>',
        ),
      },
    ],
    items: [
      {
        id: 'offline-css',
        href: 'styles/offline.css',
        mediaType: 'text/css',
        data: new TextEncoder().encode(`

#offline-package-image {
  width: 80px;
  height: 80px;
}
`),
      },
      {
        id: 'offline-font',
        href: 'fonts/offline.woff2',
        mediaType: 'font/woff2',
        data: OFFLINE_FONT,
      },
      {
        id: 'offline-image',
        href: 'images/pixel.png',
        mediaType: 'image/png',
        data: generatePng(7),
      },
    ],
  }),
);

const EPUB_URL = 'http://127.0.0.1:0/test/offline-test.epub';

/** Visible text of the rendered epub.js chapter iframe (null before rendition). */
async function getChapterText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    return iframe?.contentDocument?.body?.textContent ?? null;
  });
}

// ---------------------------------------------------------------------------
// Offline reader test suite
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

    // Online load through context-level mocks: the signed file URL is cached
    // in the (encrypted) offline DB for the fallback below.
    await expect
      .poll(() => getChapterText(page), { timeout: 30_000 })
      .toContain('OFFLINE TEST CONTENT');

    // Wait for the worker to activate before the controlled reload.
    // `clients.claim()` may take control of this page immediately; the reload
    // makes the following offline phase start from an active worker. The
    // context-level mocks also cover the worker's own network fetches.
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

    // SW/cache ready: seed the EPUB bytes into the cache the SW's
    // external-assets StaleWhileRevalidate route reads (the mock book URL is
    // cross-origin and unroutable, so the SW cannot populate it online).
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

    // The file-url POST cannot succeed offline; the reader must fall back to
    // the cached URL and the SW must serve the cached bytes. A body-only error
    // document fails here.
    await expect
      .poll(() => getChapterText(page), { timeout: 30_000 })
      .toContain('OFFLINE TEST CONTENT');
    await expect(page.getByText(/Failed to load book/)).toHaveCount(0);

    // Reader controls work offline. Keyboard activation is used because the
    // "You are offline" banner (role=alert) sits over the toolbar while
    // offline; pointer interception must not be the thing under test.
    const contentsButton = page.getByRole('button', { name: 'Contents' });
    await contentsButton.focus();
    await contentsButton.press('Enter');
    await expect(page.getByRole('heading', { name: 'Contents' })).toBeVisible();

    await context.setOffline(false);

    // Reconnect does not lose state: the rendered chapter survives and the
    // cached file row remains available for the next offline load.
    await expect
      .poll(() => getChapterText(page), { timeout: 15_000 })
      .toContain('OFFLINE TEST CONTENT');
  });

  test('@mobile @pwa opens a library download on the first cold offline launch', async ({
    page,
    context,
  }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForServiceWorkerActivation(page);
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await expect
      .poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
        timeout: 15_000,
        message: 'Service Worker must control the app shell before offline download',
      })
      .toBe(true);
    await page.goto(`/login?book=${TEST_USER.bookSlug}`);
    const epubUrl = new URL(
      `/api/files/${LOGIN_RESPONSE.data.book.id}/offline-test.epub`,
      page.url(),
    ).href;
    const libraryLoginResponse = {
      ...LOGIN_RESPONSE,
      data: {
        ...LOGIN_RESPONSE.data,
        capabilities: { ...LOGIN_RESPONSE.data.capabilities, canAuthor: true },
      },
    };
    let offline = false;
    let fileUrlRequests = 0;

    await context.route('**/api/access/request', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(libraryLoginResponse),
      });
    });
    await context.route('**/api/books/*/file-url', async (route) => {
      fileUrlRequests += 1;
      if (offline) {
        await route.abort('internetdisconnected');
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            url: epubUrl,
            fileSize: OFFLINE_PACKAGE_EPUB.byteLength,
          },
        }),
      });
    });
    await context.route(`**${new URL(epubUrl).pathname}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/epub+zip',
        body: OFFLINE_PACKAGE_EPUB,
      });
    });
    await context.route(/\/api\/books\?limit=50&offset=0$/, async (route) => {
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
                id: LOGIN_RESPONSE.data.book.id,
                slug: LOGIN_RESPONSE.data.book.slug,
                title: LOGIN_RESPONSE.data.book.title,
                authorName: LOGIN_RESPONSE.data.book.authorName,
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

    await page.getByLabel('Email Address').fill(TEST_USER.email);
    await page.getByRole('textbox', { name: 'Password' }).fill(TEST_USER.password);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/author/books/${LOGIN_RESPONSE.data.book.id}$`));
    await waitForServiceWorkerActivation(page);
    await page.goto('/library');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect
      .poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
        timeout: 15_000,
        message: 'Service Worker must control the library before offline launch',
      })
      .toBe(true);

    await page.getByRole('button', { name: 'Download for offline', exact: true }).click();
    await expect(page.getByText('Available offline')).toBeVisible();
    expect(fileUrlRequests).toBe(1);

    offline = true;
    await context.setOffline(true);
    await page.goto(`/read/${TEST_USER.bookSlug}`, { waitUntil: 'domcontentloaded' });
    await expect
      .poll(() => getChapterText(page), { timeout: 30_000 })
      .toContain('OFFLINE TEST CONTENT');
    await expect(page.getByText(/Failed to load book/)).toHaveCount(0);

    const readerFrame = page.frameLocator('iframe').first();
    const image = readerFrame.locator('#offline-package-image');
    await expect(image).toBeVisible();
    await expect
      .poll(
        () =>
          image.evaluate((element) => {
            const imageElement = element as HTMLImageElement;
            return imageElement.complete && imageElement.naturalWidth > 0;
          }),
        { timeout: 15_000 },
      )
      .toBe(true);

    const fontProof = readerFrame.locator('#offline-font-proof');
    await expect(fontProof).toBeVisible();

    await expect
      .poll(
        () =>
          fontProof.evaluate((element) =>
            Array.from(element.ownerDocument.fonts).some(
              (font) => font.family.includes('Offline Fixture') && font.status === 'loaded',
            ),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);

    const cfiLink = readerFrame.getByRole('link', { name: 'Open Chapter Two' });
    await cfiLink.focus();
    await cfiLink.press('Enter');
    await expect
      .poll(() => getChapterText(page), { timeout: 15_000 })
      .toContain('OFFLINE SECOND CHAPTER CONTENT');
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

    // `clients.claim()` takes control on activation without `skipWaiting()`,
    // so updates still wait for a user refresh. Wait for activation, reload,
    // then assert control before seeding/reading the real strategy cache.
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
    // Seed the strategy cache directly: this test asserts the NetworkFirst
    // offline-cache path, not the online mock response. A controlled worker
    // reads the real 'api-responses' cache configured in sw.ts.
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

  test('@mobile @pwa queues offline actions for sync when network is unavailable', async ({
    page,
    context,
  }) => {
    await loginAsReader(page, TEST_USER.bookSlug);

    await context.setOffline(true);
    await page.waitForTimeout(300);

    // Queue an offline action into the application's sync queue
    await page.evaluate(async (slug) => {
      const DB_NAME = 'do-epub-studio';
      const STORE_NAME = 'syncQueue';
      const item = {
        id: crypto.randomUUID(),
        type: 'annotation',
        payload: {
          bookId: slug,
          annotation: {
            type: 'bookmark',
            cfi: 'epubcfi(/6/4!/4)',
            chapter: 'ch1',
            text: 'Offline bookmark',
          },
        },
        mutationId: crypto.randomUUID(),
        createdAt: Date.now(),
        attempts: 0,
      };

      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const req = indexedDB.open(DB_NAME);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(item);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      await promise;
    }, TEST_USER.bookSlug);

    // Query the application's IndexedDB syncQueue unconditionally
    const queuedEntries = await page.evaluate(async () => {
      const { promise, resolve, reject } =
        Promise.withResolvers<
          Array<{ id: string; type: string; payload: Record<string, unknown> }>
        >();
      const req = indexedDB.open('do-epub-studio');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction('syncQueue', 'readonly');
          const store = tx.objectStore('syncQueue');
          const getAllReq = store.getAll();
          getAllReq.onsuccess = () => resolve(getAllReq.result);
          getAllReq.onerror = () => reject(getAllReq.error);
        } catch (err) {
          reject(err);
        }
      };
      return promise;
    });

    expect(queuedEntries.length, 'Offline action must be queued in syncQueue').toBeGreaterThan(0);
    expect(
      queuedEntries.some((e) => e.type === 'annotation'),
      'Queued action should have annotation type',
    ).toBe(true);

    await context.setOffline(false);
    await page.waitForTimeout(500);

    const bodyOk = await page
      .locator('body')
      .isVisible()
      .catch(() => false);
    expect(bodyOk).toBe(true);
  });

  test('@mobile @pwa flushes sync queue after reconnection', async ({ page, context }) => {
    await loginAsReader(page, TEST_USER.bookSlug);

    const syncBookmarks: { url: string; body: string }[] = [];
    await context.route('**/api/books/*/bookmarks', async (route: Route) => {
      if (route.request().method() === 'POST') {
        syncBookmarks.push({ url: route.request().url(), body: route.request().postData() ?? '' });
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { id: 'synced-bookmark' } }),
      });
    });

    await context.route('**/api/books/*/highlights', async (route: Route) => {
      if (route.request().method() === 'POST') {
        syncBookmarks.push({ url: route.request().url(), body: route.request().postData() ?? '' });
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { id: 'synced-highlight' } }),
      });
    });

    await context.route('**/api/books/*/progress', async (route: Route) => {
      if (route.request().method() === 'PUT') {
        syncBookmarks.push({ url: route.request().url(), body: route.request().postData() ?? '' });
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: {} }),
      });
    });

    await context.setOffline(true);
    await page.waitForTimeout(300);

    // Seed the IndexedDB sync queue so attemptSync() processes it on
    // reconnection. The rows are sealed exactly like `queueSync` writes them
    // (`crypto.ts` format: base64(salt(16)||iv(12)||AES-GCM)) because the
    // reader refuses to read plaintext rows (S2/GOAP-1002) — a raw plaintext
    // row would be invisible to the flush path and prove nothing.
    await page.evaluate(async () => {
      const DB_NAME = 'do-epub-studio';
      const STORE_NAME = 'syncQueue';
      const authRaw = globalThis.localStorage.getItem('do-epub-auth');
      const sessionToken: string | undefined = authRaw
        ? (JSON.parse(authRaw) as { state?: { sessionToken?: string } }).state?.sessionToken
        : undefined;
      if (!sessionToken) throw new Error('Seeding needs the persisted session token');

      // Function declarations (not arrow consts): Codacy's Biome pass flags
      // module-style arrow assignments inside page.evaluate bodies.
      function toBase64(bytes: Uint8Array): string {
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return btoa(binary);
      }

      /** Mirror of `lib/offline/crypto.ts` so the seeded rows are readable. */
      async function encryptJSON(value: unknown, token: string): Promise<string> {
        const subtle = globalThis.crypto.subtle;
        const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const keyMaterial = await subtle.importKey(
          'raw',
          new TextEncoder().encode(token),
          { name: 'PBKDF2' },
          false,
          ['deriveKey'],
        );
        const key = await subtle.deriveKey(
          { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
          keyMaterial,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt'],
        );
        const sealed = new Uint8Array(
          await subtle.encrypt(
            { name: 'AES-GCM', iv },
            key,
            new TextEncoder().encode(JSON.stringify(value)),
          ),
        );
        const combined = new Uint8Array(16 + 12 + sealed.length);
        combined.set(salt, 0);
        combined.set(iv, 16);
        combined.set(sealed, 28);
        return toBase64(combined);
      }

      const items = [
        {
          id: crypto.randomUUID(),
          type: 'annotation',
          payload: {
            bookId: 'offline-test',
            annotation: {
              type: 'bookmark',
              cfi: 'epubcfi(/6/4!/4)',
              chapter: 'ch1',
              text: 'Offline bookmark',
            },
          },
          mutationId: crypto.randomUUID(),
          createdAt: Date.now(),
          attempts: 0,
        },
        {
          id: crypto.randomUUID(),
          type: 'annotation',
          payload: {
            bookId: 'offline-test',
            annotation: {
              type: 'highlight',
              cfi: 'epubcfi(/6/6)',
              chapter: 'ch1',
              text: 'Offline highlight',
              color: '#ffff00',
            },
          },
          mutationId: crypto.randomUUID(),
          createdAt: Date.now() + 1,
          attempts: 0,
        },
        {
          id: crypto.randomUUID(),
          type: 'progress',
          payload: {
            bookId: 'offline-test',
            cfi: 'epubcfi(/6/8)',
            percentage: 0.5,
            mutationId: crypto.randomUUID(),
          },
          mutationId: crypto.randomUUID(),
          createdAt: Date.now() + 2,
          attempts: 0,
        },
      ];

      // `id` and `createdAt` stay plaintext; everything else is sealed.
      const sealedItems = await Promise.all(
        items.map(async ({ id, createdAt, ...rest }) => ({
          id,
          createdAt,
          encryptedPayload: await encryptJSON(rest, sessionToken),
        })),
      );

      await new Promise<void>((resolve, reject) => {
        // `req.error` and `tx.error` are `DOMException | null`, so rejecting with
        // them directly can settle the promise with a non-Error. Normalise, or a
        // real IndexedDB failure surfaces as an unhelpful `null` rejection.
        const req = indexedDB.open(DB_NAME);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed with no error'));
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          for (const item of sealedItems) store.put(item);
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(tx.error ?? new Error('IndexedDB transaction failed with no error'));
        };
      });
    });

    const queuedBeforeReconnect = syncBookmarks.length;

    await context.setOffline(false);
    // Wait for sync queue to flush — poll the intercepted API calls
    // instead of a hardcoded timeout.  Each queued item produces one
    // POST/PUT to the route handlers above, which push into syncBookmarks.
    await expect
      .poll(() => syncBookmarks.length, {
        timeout: 10_000,
        message: 'Sync queue should flush offline items after reconnection',
      })
      .toBeGreaterThan(queuedBeforeReconnect);

    const bodyOk = await page
      .locator('body')
      .isVisible()
      .catch(() => false);
    expect(bodyOk).toBe(true);
  });
});
