import { expect, type Page } from '@playwright/test';
import {
  BOOK_FILE_CACHE_PATH,
  DB_NAME,
  SEEDED_BOOK_ID,
  SEEDED_INSIGHT_DATE,
  USER_STORES,
  openOfflineDatabase,
  type CacheState,
  type StoreCounts,
} from './logout-teardown-helpers';

/**
 * Row counts of the user-specific stores (read-only, no schema upgrade).
 *
 * The counts speak about the stores as a whole: they include the app's own
 * rows (the signed file URL in `bookFiles`) and must be zero once the
 * teardown ran.
 */
export async function readStoreCounts(page: Page): Promise<StoreCounts> {
  await openOfflineDatabase(page);
  return page.evaluate(
    async ({ dbName, stores }) => {
      const {
        promise: dbPromise,
        resolve: resolveDb,
        reject: rejectDb,
      } = Promise.withResolvers<IDBDatabase>();
      const openRequest = indexedDB.open(dbName);
      openRequest.onerror = () => rejectDb(openRequest.error ?? new Error('IndexedDB open failed'));
      openRequest.onsuccess = () => resolveDb(openRequest.result);
      const db = await dbPromise;
      const missing = stores.filter((name) => !db.objectStoreNames.contains(name));
      if (missing.length > 0) {
        db.close();
        throw new Error(`Missing offline stores: ${missing.join(', ')}`);
      }

      const read = db.transaction(stores, 'readonly');
      const counts = await Promise.all(
        stores.map((name) => {
          const { promise, resolve, reject } = Promise.withResolvers<number>();
          const request = read.objectStore(name).count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error('count failed'));
          return promise;
        }),
      );
      db.close();

      return {
        annotations: counts[0] ?? 0,
        readingInsights: counts[1] ?? 0,
        feedbackDrafts: counts[2] ?? 0,
        bookFiles: counts[3] ?? 0,
      };
    },
    { dbName: DB_NAME, stores: [...USER_STORES] },
  );
}

/** Whether the seeded rows are still present in the offline database. */
export async function readSeededRowPresence(page: Page): Promise<StoreCounts> {
  await openOfflineDatabase(page);
  return page.evaluate(
    async ({ dbName, bookId, insightDate, annotationId, draftId }) => {
      const {
        promise: dbPromise,
        resolve: resolveDb,
        reject: rejectDb,
      } = Promise.withResolvers<IDBDatabase>();
      const openRequest = indexedDB.open(dbName);
      openRequest.onerror = () => rejectDb(openRequest.error ?? new Error('IndexedDB open failed'));
      openRequest.onsuccess = () => resolveDb(openRequest.result);
      const db = await dbPromise;
      const read = db.transaction(
        ['annotations', 'readingInsights', 'feedbackDrafts', 'bookFiles'],
        'readonly',
      );
      function lookup(
        store: string,
        key: IDBValidKey,
      ): Promise<Record<string, unknown> | undefined> {
        const { promise, resolve, reject } = Promise.withResolvers<
          Record<string, unknown> | undefined
        >();
        const request = read.objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result as Record<string, unknown> | undefined);
        request.onerror = () => reject(request.error ?? new Error('read failed'));
        return promise;
      }

      const [annotation, insight, draft, bookFile] = await Promise.all([
        lookup('annotations', annotationId),
        lookup('readingInsights', [bookId, insightDate]),
        lookup('feedbackDrafts', draftId),
        lookup('bookFiles', bookId),
      ]);
      db.close();

      return {
        annotations: annotation ? 1 : 0,
        readingInsights: insight ? 1 : 0,
        feedbackDrafts: draft ? 1 : 0,
        bookFiles: bookFile ? 1 : 0,
      };
    },
    {
      dbName: DB_NAME,
      bookId: SEEDED_BOOK_ID,
      insightDate: SEEDED_INSIGHT_DATE,
      annotationId: 'annotation-logout-teardown',
      draftId: 'draft-logout-teardown',
    },
  );
}

/** Put the book payload into the `book-content` cache the app purges. */
export async function seedBookContentCache(page: Page, epubBuffer: Buffer): Promise<void> {
  await page.evaluate(
    async ({ url, bytes }) => {
      const cache = await caches.open('book-content');
      await cache.put(
        url,
        new Response(new Uint8Array(bytes), {
          headers: { 'Content-Type': 'application/epub+zip' },
        }),
      );
    },
    { url: BOOK_FILE_CACHE_PATH, bytes: Array.from(epubBuffer) },
  );
}

/** Report whether `book-content` (and the seeded entry) survived. */
export async function readBookContentCacheState(page: Page): Promise<CacheState> {
  return page.evaluate(
    async ({ url }) => {
      const cacheExists = (await caches.keys()).includes('book-content');
      let entryFound = false;
      if (cacheExists) {
        const cache = await caches.open('book-content');
        entryFound = Boolean(await cache.match(url));
      }
      return { cacheExists, entryFound };
    },
    { url: BOOK_FILE_CACHE_PATH },
  );
}

/** Text of every book iframe plus the epub content host. */
export async function readReaderFrameText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const frames = Array.from(document.querySelectorAll('iframe'));
    const frameText = frames
      .map((frame) => frame.contentDocument?.body?.textContent ?? '')
      .join(' ');
    const hostText = document.querySelector('[data-epub-content-host]')?.textContent ?? '';
    return `${frameText} ${hostText}`;
  });
}

/**
 * Activate the reader's visible "Sign Out" control and confirm the dialog.
 *
 * Wide viewports render it as a toolbar button; narrow viewports hide the
 * desktop action row behind the container-query overflow menu, where the
 * entry is a `menuitem`. Only a visible control is activated — dispatching on
 * the hidden desktop button would prove the handler, not the accessible
 * control a reader actually operates.
 *
 * Since plan 317 (F4) the control opens a confirmation dialog stating that
 * device-local data will be erased; sign-out only proceeds on confirm, so
 * this helper confirms it and callers observe the post-sign-out state.
 */
export async function clickVisibleSignOut(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, 0));

  const wideSignOut = page
    .locator('.cq-reader-toolbar-actions')
    .getByRole('button', { name: 'Sign Out' })
    .first();
  if (await wideSignOut.isVisible().catch(() => false)) {
    await wideSignOut.click();
  } else {
    const moreOptions = page
      .locator('.cq-reader-toolbar-overflow')
      .getByRole('button', { name: /more options/i })
      .first();
    await expect(moreOptions).toBeVisible({ timeout: 20000 });
    await moreOptions.click();
    const signOutMenuItem = page
      .locator('.cq-reader-toolbar-overflow')
      .getByRole('menuitem', { name: 'Sign Out' })
      .first();
    await expect(signOutMenuItem).toBeVisible({ timeout: 20000 });
    await signOutMenuItem.click();
  }

  const confirmDialog = page.getByRole('dialog', { name: 'Sign out?' });
  await expect(confirmDialog).toBeVisible({ timeout: 20000 });
  await confirmDialog.getByRole('button', { name: 'Sign Out' }).click();
}
