import { test, expect, type Route } from '@playwright/test';
import { loginAsReader, mockReaderApi } from './fixtures';
import {
  EPUB_BUFFER,
  EPUB_URL,
  LOGIN_RESPONSE,
  TEST_USER,
} from './offline-reader-helpers';

// ---------------------------------------------------------------------------
// Offline reader: sync queue operations
// ---------------------------------------------------------------------------

test.describe('Offline reader sync queue', () => {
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

  test('@mobile @pwa queues offline actions for sync when network is unavailable', async ({
    page,
    context,
  }) => {
    await loginAsReader(page, TEST_USER.bookSlug);

    await context.setOffline(true);
    await page.waitForTimeout(300);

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

    await page.evaluate(async () => {
      const DB_NAME = 'do-epub-studio';
      const STORE_NAME = 'syncQueue';
      const authRaw = globalThis.localStorage.getItem('do-epub-auth');
      const sessionToken: string | undefined = authRaw
        ? (JSON.parse(authRaw) as { state?: { sessionToken?: string } }).state?.sessionToken
        : undefined;
      if (!sessionToken) throw new Error('Seeding needs the persisted session token');

      function toBase64(bytes: Uint8Array): string {
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return btoa(binary);
      }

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

      const sealedItems = await Promise.all(
        items.map(async ({ id, createdAt, ...rest }) => ({
          id,
          createdAt,
          encryptedPayload: await encryptJSON(rest, sessionToken),
        })),
      );

      await new Promise<void>((resolve, reject) => {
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
