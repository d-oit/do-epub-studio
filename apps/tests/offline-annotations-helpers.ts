import { type Page } from '@playwright/test';
import { decryptJSON } from '../web/src/lib/offline/crypto';
import { OFFLINE_DB_NAME, OFFLINE_DB_VERSION } from '../web/src/lib/offline/idb-schema';
import { createMinimalEpub, TEST_USER } from './fixtures';

export const EPUB_BUFFER = createMinimalEpub(
  [
    {
      id: 'c1',
      href: 'chapter1.xhtml',
      title: 'Chapter 1',
      body: '<p>OFFLINE ANNOTATION PASSAGE</p>',
    },
    {
      id: 'c2',
      href: 'chapter2.xhtml',
      title: 'Chapter 2',
      body: '<p>SECOND OFFLINE CHAPTER</p>',
    },
  ],
  { title: 'A1 Offline Book', identifier: 'urn:uuid:offline-annotations-book' },
);

export const EPUB_URL = 'http://127.0.0.1:0/test/offline-annotations.epub';

export const FULL_CAPABILITIES_LOGIN = {
  ok: true,
  data: {
    sessionToken: 'test-offline-session-token',
    book: {
      id: 'book-offline-a1',
      slug: TEST_USER.bookSlug,
      title: 'A1 Offline Book',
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

export type StoredOfflineDatabase = {
  annotations: Record<string, unknown>[];
  queue: Record<string, unknown>[];
};

export async function readOfflineDatabase(page: Page): Promise<StoredOfflineDatabase> {
  return page.evaluate(
    async ({ dbName, dbVersion }) => {
      const request = indexedDB.open(dbName, dbVersion);
      return new Promise<StoredOfflineDatabase>((resolve, reject) => {
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['annotations', 'syncQueue'], 'readonly');
          const annotations = tx.objectStore('annotations').getAll();
          const queue = tx.objectStore('syncQueue').getAll();
          tx.oncomplete = () => {
            db.close();
            resolve({
              annotations: annotations.result as Record<string, unknown>[],
              queue: queue.result as Record<string, unknown>[],
            });
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('IndexedDB transaction failed'));
          };
        };
      });
    },
    { dbName: OFFLINE_DB_NAME, dbVersion: OFFLINE_DB_VERSION },
  );
}

export async function decryptQueueItems(
  queue: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  return Promise.all(
    queue.map((item) => {
      if (typeof item.encryptedPayload !== 'string') {
        throw new Error('Sync queue record must store its payload encrypted');
      }
      return decryptJSON<Record<string, unknown>>(
        item.encryptedPayload,
        FULL_CAPABILITIES_LOGIN.data.sessionToken,
      );
    }),
  );
}

export interface ServerHighlightDTO {
  id: string;
  chapterRef: string | null;
  cfiRange: string | null;
  selectedText: string;
  note: string | null;
  color: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServerCommentDTO {
  id: string;
  displayName: string;
  isOwn: boolean;
  chapterRef: string | null;
  cfiRange: string | null;
  selectedText: string | null;
  body: string;
  status: string;
  visibility: string;
  parentCommentId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface HighlightCreateRequest {
  mutationId?: string;
  locator: { chapterRef: string; cfi: string; selectedText: string };
  note?: string;
  color?: string;
}

export interface CommentCreateRequest {
  mutationId?: string;
  locator?: { chapterRef: string; cfi: string; selectedText: string };
  body: string;
  visibility?: string;
}

export interface CapturedCreateRequest<T> {
  authorization: string | undefined;
  body: T;
}
