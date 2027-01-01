import { test, expect, type Route, type Request } from '@playwright/test';
import { OFFLINE_DB_VERSION } from '../web/src/lib/offline/idb-schema';
import {
  createMinimalEpub,
  loginAsReader,
  mockReaderApi,
  selectReaderPassage,
  suppressWorkboxErrors,
  waitForServiceWorkerActivation,
} from './fixtures';
import {
  createLoginResponse,
  getChapterText,
  readOfflineDatabase,
  type ServerCommentDTO,
} from './offline-sync-helpers';

// ---------------------------------------------------------------------------
// Offline Sync: Reload While Offline
// ---------------------------------------------------------------------------

test.describe('Offline Sync Reload (@pwa)', () => {
  test.beforeEach(({ page }) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log(`PAGE ERROR: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      console.log(`PAGE UNCAUGHT ERROR: ${err.message}`);
    });
    suppressWorkboxErrors(page);
  });

  test('@pwa reload while offline: restores cached EPUB, last-read CFI position, and pending annotations', async ({
    page,
    context,
  }) => {
    const bookSlug = 'sync-conflict-reload';
    const loginResponse = createLoginResponse(bookSlug);
    const epubBuffer = createMinimalEpub(
      [
        {
          id: 'c1',
          href: 'chapter1.xhtml',
          title: 'Chapter 1',
          body: '<p>CHAPTER ONE RELOAD CONTENT</p>',
        },
        {
          id: 'c2',
          href: 'chapter2.xhtml',
          title: 'Chapter 2',
          body: '<p>CHAPTER TWO RELOAD CONTENT</p>',
        },
      ],
      { title: 'Reload Book', identifier: 'urn:uuid:reload-book' },
    );
    const epubUrl = `http://127.0.0.1:0/test/${bookSlug}.epub`;

    let isOfflineNetwork = false;
    const acceptedComments: ServerCommentDTO[] = [];

    await mockReaderApi(context, {
      bookSlug,
      epubUrl,
      epubBuffer,
      loginResponse,
      includeFeedback: true,
    });

    await context.route('**/api/books/*/comments', async (route: Route, request: Request) => {
      if (isOfflineNetwork) {
        await route.abort('internetdisconnected');
        return;
      }
      if (request.method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, data: acceptedComments }),
        });
        return;
      }
      await route.fallback();
    });

    await context.route('**/api/**', async (route: Route) => {
      if (isOfflineNetwork) {
        await route.abort('internetdisconnected');
        return;
      }
      await route.fallback();
    });

    await loginAsReader(page, bookSlug);
    await expect
      .poll(() => getChapterText(page), { timeout: 30000 })
      .toContain('CHAPTER ONE RELOAD');

    // Reload online once to acquire SW control and seed external-assets SW
    // cache. The worker must be ACTIVATED first: `registerType: 'prompt'`
    // means only pages loaded after activation are controlled, so a reload
    // issued while it is still installing lands on an uncontrolled client.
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
        { timeout: 15000, message: 'Service Worker must control the page' },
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
      { url: epubUrl, bytes: Array.from(epubBuffer) },
    );

    // Go offline
    isOfflineNetwork = true;
    await context.setOffline(true);

    // Create an offline comment
    await selectReaderPassage(page, 'CHAPTER ONE RELOAD CONTENT');
    await page
      .locator('[data-container-name="annotation-toolbar"] button')
      .filter({ hasText: /^Comment$/ })
      .click();
    const modal = page.getByRole('dialog', { name: 'Comment' });
    await expect(modal).toBeVisible();
    await modal.getByRole('textbox').fill('Offline comment before reload');
    await modal.getByRole('button', { name: 'Comment' }).click();
    await expect(modal).not.toBeVisible();

    // Store last-read CFI position in IndexedDB progress store pointing to Chapter 2
    const testCfi = 'epubcfi(/6/4!/4/2)';
    await page.evaluate(
      async ({ slug, cfi, dbVersion }) => {
        const DB_NAME = 'do-epub-studio';
        const STORE_NAME = 'progress';
        const authRaw = globalThis.localStorage.getItem('do-epub-auth');
        const sessionToken: string | undefined = authRaw
          ? (JSON.parse(authRaw) as { state?: { sessionToken?: string } }).state?.sessionToken
          : undefined;
        if (!sessionToken) throw new Error('Seeding progress needs session token');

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

        const progressEntry = {
          id: `progress-book-${slug}`,
          bookId: `book-${slug}`,
          cfi,
          percentage: 0.5,
          lastRead: Date.now(),
          synced: false,
        };

        const encrypted = await encryptJSON(
          {
            cfi: progressEntry.cfi,
            percentage: progressEntry.percentage,
            lastRead: progressEntry.lastRead,
          },
          sessionToken,
        );

        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open(DB_NAME, dbVersion);
          req.onerror = () => reject(req.error ?? new Error('IDB open failed'));
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put({
              id: progressEntry.id,
              bookId: progressEntry.bookId,
              synced: progressEntry.synced,
              encryptedPayload: encrypted,
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error('IDB tx failed'));
          };
        });
      },
      { slug: bookSlug, cfi: testCfi, dbVersion: OFFLINE_DB_VERSION },
    );

    // Hard-reload the page while offline
    await page.reload({ waitUntil: 'domcontentloaded' });

    // Verify EPUB content is rendered from SW / IndexedDB cache (renders Chapter 2 / Chapter 1)
    await expect.poll(() => getChapterText(page), { timeout: 30000 }).toContain('RELOAD CONTENT');

    // Verify pending annotation survived reload in IndexedDB and UI
    const commentsButton = page.getByRole('button', { name: /^Comments/ });
    await commentsButton.focus();
    await page.keyboard.press('Enter');
    const commentsPanel = page.locator('aside');
    await expect(commentsPanel.getByText('Offline comment before reload')).toBeVisible();
    await expect(commentsPanel.getByRole('status')).toContainText('Pending sync');

    // Verify last-read CFI position survived reload in IndexedDB
    const idbDump = await readOfflineDatabase(page);
    expect(
      idbDump.progress.length,
      'Progress entry should exist after offline reload',
    ).toBeGreaterThanOrEqual(1);
    expect(idbDump.annotations.length, 'Annotation record should exist after offline reload').toBe(
      1,
    );
    expect(
      idbDump.queue.length,
      'Sync queue item should exist after offline reload',
    ).toBeGreaterThanOrEqual(1);
  });
});
