import { type Page } from '@playwright/test';
import { encryptJSON } from '../web/src/lib/offline/crypto';
import { TEST_USER } from './fixtures';

/** Matches `DB_NAME`/`DB_VERSION` in `apps/web/src/lib/offline/db.ts`. */
export const DB_NAME = 'do-epub-studio';
export const DB_VERSION = 5;
/** The four user-specific stores this spec seeds and then checks. */
export const USER_STORES = [
  'annotations',
  'readingInsights',
  'feedbackDrafts',
  'bookFiles',
] as const;

export const BOOK_SLUG = 'logout-teardown-book';
export const BOOK_ID = 'book-logout-teardown';
export const BOOK_TITLE = 'Logout Teardown Book';
/**
 * Key of the seeded rows. Deliberately distinct from the open book's id: the
 * app writes its own `bookFiles` row (the signed file URL) under the open
 * book's id, and a late app write must never overwrite the seeded row.
 */
export const SEEDED_BOOK_ID = 'book-logout-teardown-seeded';
/** Marker rendered inside the sandboxed book frame — proves the book rendered. */
export const CHAPTER_MARKER = 'LOGOUT TEARDOWN CHAPTER CONTENT';
/** Fake session token; used only to encrypt the seeded rows. */
export const SESSION_TOKEN = 'logout-teardown-session-token';
/** Same-origin path the service worker's `book-content` route matches. */
export const BOOK_FILE_CACHE_PATH = `/api/files/${BOOK_ID}/logout-teardown.epub`;
/** Same-origin EPUB path served through the mocked route. */
export const EPUB_PATH = `/e2e/${BOOK_SLUG}.epub`;
/** Seeded insight bucket key — the app only ever writes today's date key. */
export const SEEDED_INSIGHT_DATE = '2020-06-15';

export const LOGIN_RESPONSE = {
  ok: true,
  data: {
    sessionToken: SESSION_TOKEN,
    book: {
      id: BOOK_ID,
      slug: BOOK_SLUG,
      title: BOOK_TITLE,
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

export type StoreCounts = Record<(typeof USER_STORES)[number], number>;

export interface CacheState {
  /** `book-content` is still listed in `caches.keys()`. */
  cacheExists: boolean;
  /** The seeded book payload is still retrievable from `book-content`. */
  entryFound: boolean;
}

export interface SeedPayload {
  annotation: Record<string, unknown>;
  insight: Record<string, unknown>;
  draft: Record<string, unknown>;
  bookFile: Record<string, unknown>;
}

/**
 * Tolerate the page errors this scenario provokes on purpose, and rethrow
 * everything else.
 *
 * Signing out tears the session down first and unmounts the reader second, so
 * the reader's unmount flush tries to persist progress *after* the session is
 * gone. The app fails closed there (S2: `encryptEntry` refuses to write
 * without a session), which surfaces as an aborted/unauthorized persistence
 * rejection. That is the designed behaviour of the teardown, not an app
 * defect, so it must not fail the run — every other page error still does.
 */
export function tolerateExpectedTeardownErrors(page: Page): void {
  page.on('pageerror', (error) => {
    const message = error.message;
    if (message.includes("reading 'waiting'")) return;
    if (
      /Failed to load resource|ERR_CONNECTION_REFUSED|access control checks|Failed to fetch|AbortError|net::ERR_|Worker initialization failed/i.test(
        message,
      )
    ) {
      return;
    }
    if (/Authentication required for sensitive offline storage/i.test(message)) return;
    if (/Session expired/i.test(message)) return;
    throw error;
  });
}

/**
 * Build the rows exactly the way the app stores them: routing fields in the
 * clear, everything else inside `encryptedPayload` (AES-GCM, keyed by the
 * session token). A plaintext seed would be refused by `decryptEntry` (S2),
 * so encrypting with the app's own crypto keeps the seed realistic.
 */
export async function buildEncryptedSeedPayload(): Promise<SeedPayload> {
  const annotationCiphertext = await encryptJSON(
    {
      type: 'highlight',
      cfi: 'epubcfi(/6/2[c1]!/4/2/1:0)',
      endCfi: 'epubcfi(/6/2[c1]!/4/2/1:12)',
      text: 'LOGOUT TEARDOWN ANNOTATION',
      color: '#ffff00',
      chapter: 'chapter1.xhtml',
      createdAt: 1_767_225_600_000,
      mutationId: 'mutation-logout-teardown-annotation',
    },
    SESSION_TOKEN,
  );
  const insightCiphertext = await encryptJSON(
    {
      activeMinutes: 12,
      activePages: 3,
      lastUpdated: 1_767_225_600_000,
    },
    SESSION_TOKEN,
  );
  const draftCiphertext = await encryptJSON(
    {
      kind: 'suggestion',
      category: 'grammar',
      body: 'LOGOUT TEARDOWN DRAFT',
      anchor: { selectedText: CHAPTER_MARKER, chapterRef: 'chapter1.xhtml' },
      createdAt: 1_767_225_600_000,
      updatedAt: 1_767_225_600_000,
    },
    SESSION_TOKEN,
  );
  const bookFileCiphertext = await encryptJSON(
    {
      url: `https://example.com/${BOOK_SLUG}.epub`,
      fileId: 'file-logout-teardown',
    },
    SESSION_TOKEN,
  );

  return {
    annotation: {
      id: 'annotation-logout-teardown',
      bookId: SEEDED_BOOK_ID,
      synced: false,
      encryptedPayload: annotationCiphertext,
    },
    insight: {
      bookId: SEEDED_BOOK_ID,
      date: SEEDED_INSIGHT_DATE,
      encryptedPayload: insightCiphertext,
    },
    draft: {
      id: 'draft-logout-teardown',
      bookId: SEEDED_BOOK_ID,
      ownerEmail: TEST_USER.email,
      mutationId: 'mutation-logout-teardown',
      delivery: 'draft',
      encryptedPayload: draftCiphertext,
    },
    bookFile: {
      bookId: SEEDED_BOOK_ID,
      cachedAt: 1_767_225_600_000,
      encryptedPayload: bookFileCiphertext,
    },
  };
}

/**
 * Open (and if necessary create) the app's offline database in the browser.
 *
 * The store layout mirrors `apps/web/src/lib/offline/db.ts` (DB_VERSION 5).
 * The app creates this database itself, but its upgrade callback only creates
 * the v1 stores when `oldVersion < 1` — a database created by an earlier open
 * at version 1 would leave the app without `progress`, `annotations`,
 * `syncQueue`, `permissions` and `readingInsights`. Mirroring the schema here
 * keeps the seed valid no matter which side opens the database first.
 */
export async function openOfflineDatabase(page: Page): Promise<void> {
  await page.evaluate(
    async ({ dbName, dbVersion }) => {
      function createAppStores(db: IDBDatabase): void {
        if (!db.objectStoreNames.contains('progress')) {
          const store = db.createObjectStore('progress', { keyPath: 'id' });
          store.createIndex('bookId', 'bookId');
          store.createIndex('synced', 'synced');
        }
        if (!db.objectStoreNames.contains('annotations')) {
          const store = db.createObjectStore('annotations', { keyPath: 'id' });
          store.createIndex('bookId', 'bookId');
          store.createIndex('synced', 'synced');
        }
        if (!db.objectStoreNames.contains('syncQueue')) {
          const store = db.createObjectStore('syncQueue', { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt');
        }
        if (!db.objectStoreNames.contains('permissions')) {
          db.createObjectStore('permissions', { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains('readingInsights')) {
          const store = db.createObjectStore('readingInsights', { keyPath: ['bookId', 'date'] });
          store.createIndex('bookId', 'bookId');
        }
        if (!db.objectStoreNames.contains('conflicts')) {
          db.createObjectStore('conflicts', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('feedbackDrafts')) {
          const store = db.createObjectStore('feedbackDrafts', { keyPath: 'id' });
          store.createIndex('ownerBook', ['ownerEmail', 'bookId']);
        }
        if (!db.objectStoreNames.contains('bookFiles')) {
          db.createObjectStore('bookFiles', { keyPath: 'bookId' });
        }
      }

      function openWithVersion(): Promise<IDBDatabase> {
        const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
        const request = indexedDB.open(dbName, dbVersion);
        request.onupgradeneeded = () => createAppStores(request.result);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
        request.onsuccess = () => resolve(request.result);
        return promise;
      }

      function openCurrent(): Promise<IDBDatabase> {
        const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
        const request = indexedDB.open(dbName);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
        request.onsuccess = () => resolve(request.result);
        return promise;
      }

      let db: IDBDatabase;
      try {
        db = await openWithVersion();
      } catch (error) {
        if (error instanceof DOMException && error.name === 'VersionError') {
          db = await openCurrent();
        } else {
          throw error;
        }
      }
      db.close();
    },
    { dbName: DB_NAME, dbVersion: DB_VERSION },
  );
}

/**
 * Seed the app's offline database with one representative row per
 * user-specific store.
 */
export async function seedDeviceRows(page: Page): Promise<void> {
  await openOfflineDatabase(page);
  const payload = await buildEncryptedSeedPayload();

  await page.evaluate(
    async ({ dbName, seed }) => {
      const {
        promise: dbPromise,
        resolve: resolveDb,
        reject: rejectDb,
      } = Promise.withResolvers<IDBDatabase>();
      const request = indexedDB.open(dbName);
      request.onerror = () => rejectDb(request.error ?? new Error('IndexedDB open failed'));
      request.onsuccess = () => resolveDb(request.result);
      const db = await dbPromise;
      const stores = ['annotations', 'readingInsights', 'feedbackDrafts', 'bookFiles'];
      const write = db.transaction(stores, 'readwrite');
      write.objectStore('annotations').put(seed.annotation);
      write.objectStore('readingInsights').put(seed.insight);
      write.objectStore('feedbackDrafts').put(seed.draft);
      write.objectStore('bookFiles').put(seed.bookFile);
      const {
        promise: writePromise,
        resolve: resolveWrite,
        reject: rejectWrite,
      } = Promise.withResolvers<void>();
      write.oncomplete = () => resolveWrite();
      write.onerror = () => rejectWrite(write.error ?? new Error('seed write failed'));
      write.onabort = () => rejectWrite(write.error ?? new Error('seed write aborted'));
      await writePromise;
      db.close();
    },
    { dbName: DB_NAME, seed: payload },
  );
}
