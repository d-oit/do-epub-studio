import { closeDb, getSyncQueue } from './db';
import { OFFLINE_DB_NAME } from './idb-schema';
import { closeManifestDb } from './manifest-store';
import { getCacheStorage, type CacheStorageLike } from './cache';
import { tierOfCacheName } from './ownership';

/**
 * Full local reset of app-owned reading data (issue #1615).
 *
 * Distinct from the one-click cache cleanup (`cache-cleanup.ts`): this wipes
 * the app-owned IndexedDB database (`do-epub-studio`: progress, annotations,
 * sync queue, insights, conflicts, drafts, permissions, manifests) and every
 * app-owned Cache Storage entry, including verified book packages. Unknown
 * cache names, Workbox precache and the auth database (`do-epub-auth`) are
 * never touched — auth teardown stays with `auth-loss-cleanup.ts`.
 *
 * Deletion outcomes are reported honestly: a database delete that is blocked
 * by another tab's connection or that errors is never reported as success.
 */
export interface LocalResetResult {
  /** Pending (unsynced) queue items observed at reset time. */
  pendingWork: number;
  dbDeleted: boolean;
  /** Another tab held an open connection; the delete did not complete. */
  blocked: boolean;
  dbError: string | null;
  removedCaches: string[];
  failedCaches: string[];
}

/** Number of queued, not-yet-synced items, for the confirmation UI. */
export async function getPendingSyncWorkCount(): Promise<number> {
  try {
    const queue = await getSyncQueue();
    return queue.length;
  } catch {
    return 0;
  }
}

/** How long a blocked delete waits for the blocker to release the database
 * before the reset reports `blocked`. IndexedDB provides no way to cancel a
 * pending delete; without the grace window, a blocker that closes immediately
 * after the report would still complete the deletion later. */
const BLOCKED_GRACE_MS = 1500;

function deleteOwnedDatabase(): Promise<{
  deleted: boolean;
  blocked: boolean;
  error: string | null;
}> {
  const { promise, resolve } = Promise.withResolvers<{
    deleted: boolean;
    blocked: boolean;
    error: string | null;
  }>();
  let settled = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const finish = (outcome: { deleted: boolean; blocked: boolean; error: string | null }) => {
    if (settled) return;
    settled = true;
    clearTimeout(graceTimer);
    resolve(outcome);
  };
  try {
    const req = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
    req.onsuccess = () => finish({ deleted: true, blocked: false, error: null });
    req.onerror = () =>
      finish({ deleted: false, blocked: false, error: 'Database deletion failed' });
    req.onblocked = () => {
      // Another tab still holds the connection. Wait a short grace window: a
      // blocker that releases in time still yields an honest success (the
      // caches are then swept too). Only after the grace do we report the
      // blocked state — a late completion after that report leaves owned
      // cache leftovers to the recovery sweep on next start.
      graceTimer = setTimeout(
        () => finish({ deleted: false, blocked: true, error: null }),
        BLOCKED_GRACE_MS,
      );
    };
  } catch (error) {
    finish({
      deleted: false,
      blocked: false,
      error: error instanceof Error ? error.message : 'Database deletion failed',
    });
  }
  return promise;
}

export async function resetLocalReadingData(
  deps: { cacheStorage?: CacheStorageLike } = {},
): Promise<LocalResetResult> {
  // Snapshot pending work BEFORE closing the connection.
  const pendingWork = await getPendingSyncWorkCount();

  // Release this tab's connections (db.ts and manifest-store.ts each hold
  // one) so the delete can proceed; other tabs surface as onblocked.
  closeDb();
  closeManifestDb();

  const dbOutcome = await deleteOwnedDatabase();

  const cacheStorage = deps.cacheStorage ?? getCacheStorage();
  const removedCaches: string[] = [];
  const failedCaches: string[] = [];
  if (dbOutcome.deleted && cacheStorage) {
    const names = await cacheStorage.keys();
    for (const name of names) {
      // Every tier we own (book packages, staging, derived, transient).
      // Unknown names and Workbox precache (null tier) stay.
      if (tierOfCacheName(name) === null) continue;
      try {
        if (await cacheStorage.delete(name)) {
          removedCaches.push(name);
        } else {
          failedCaches.push(name);
        }
      } catch {
        failedCaches.push(name);
      }
    }
  }

  return {
    pendingWork,
    dbDeleted: dbOutcome.deleted,
    blocked: dbOutcome.blocked,
    dbError: dbOutcome.error,
    removedCaches,
    failedCaches,
  };
}
