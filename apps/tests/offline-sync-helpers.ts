import { type Page } from '@playwright/test';
import { decryptJSON } from '../web/src/lib/offline/crypto';
import { OFFLINE_DB_NAME, OFFLINE_DB_VERSION } from '../web/src/lib/offline/idb-schema';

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
  mutationId?: string;
}

export interface CommentCreateRequest {
  mutationId?: string;
  locator?: { chapterRef: string; cfi: string; selectedText: string };
  body: string;
  visibility?: string;
}

export interface StoredOfflineDatabase {
  annotations: Record<string, unknown>[];
  queue: Record<string, unknown>[];
  progress: Record<string, unknown>[];
}

export function createLoginResponse(slug: string) {
  return {
    ok: true,
    data: {
      sessionToken: `test-session-token-${slug}`,
      book: {
        id: `book-${slug}`,
        slug,
        title: `Test Book ${slug}`,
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
}

export async function readOfflineDatabase(page: Page): Promise<StoredOfflineDatabase> {
  return page.evaluate(
    async ({ dbName, dbVersion }) => {
      const request = indexedDB.open(dbName, dbVersion);
      return new Promise<StoredOfflineDatabase>((resolve, reject) => {
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
        request.onsuccess = () => {
          const db = request.result;
          const stores = ['annotations', 'syncQueue', 'progress'];
          const existingStores = stores.filter((s) => db.objectStoreNames.contains(s));
          if (existingStores.length === 0) {
            db.close();
            resolve({ annotations: [], queue: [], progress: [] });
            return;
          }
          const tx = db.transaction(existingStores, 'readonly');
          const annotations = db.objectStoreNames.contains('annotations')
            ? tx.objectStore('annotations').getAll()
            : null;
          const queue = db.objectStoreNames.contains('syncQueue')
            ? tx.objectStore('syncQueue').getAll()
            : null;
          const progress = db.objectStoreNames.contains('progress')
            ? tx.objectStore('progress').getAll()
            : null;

          tx.oncomplete = () => {
            db.close();
            resolve({
              annotations: (annotations?.result as Record<string, unknown>[]) ?? [],
              queue: (queue?.result as Record<string, unknown>[]) ?? [],
              progress: (progress?.result as Record<string, unknown>[]) ?? [],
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
  sessionToken: string,
): Promise<Record<string, unknown>[]> {
  return Promise.all(
    queue.map((item) => {
      if (typeof item.encryptedPayload !== 'string') {
        return Promise.resolve(item);
      }
      return decryptJSON<Record<string, unknown>>(item.encryptedPayload, sessionToken);
    }),
  );
}

export async function getChapterText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const iframes = Array.from(document.querySelectorAll('iframe'));
    const texts = iframes.map(
      (f) =>
        f.contentDocument?.body?.textContent ?? f.contentWindow?.document?.body?.textContent ?? '',
    );
    return (
      texts.join(' ') ||
      (document.querySelector('div[data-reader-viewer="true"]')?.textContent ?? '')
    );
  });
}
