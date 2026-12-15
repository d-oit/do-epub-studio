import { getCacheStorage, type CacheStorageLike } from './cache';
import { STAGING_CACHE_PREFIX, TIER_DERIVED, TIER_TRANSIENT, tierOfCacheName } from './ownership';

/**
 * One-click cache cleanup (issue #1615).
 *
 * Removes ONLY recognized disposable caches: derived (render/image/EPUB
 * content caches) and transient (API/external asset HTTP caches) tiers from
 * `tierOfCacheName`. Explicitly never touches:
 * - book packages (`dl/<bookId>`) — offline copies are removed explicitly
 *   and per book from the library;
 * - staging caches (`dl-staging/…`) — they belong to in-flight downloads and
 *   are owned by the quota-pressure eviction flow, which stamps their
 *   manifests as failed before removal;
 * - Workbox precache (app shell) and unknown cache names — tierOfCacheName
 *   returns null for both;
 * - any IndexedDB data (progress, annotations, sync queue).
 */
export interface CacheCleanupResult {
  removed: string[];
  /** Caches that could not be deleted (in use or rejected). */
  failed: string[];
  /** Count of caches intentionally skipped (protected/staging/unknown). */
  skipped: number;
}

export async function clearDisposableCaches(
  deps: { cacheStorage?: CacheStorageLike | null } = {},
): Promise<CacheCleanupResult> {
  // Explicit null means "CacheStorage unavailable" (test/SSR); undefined
  // falls back to the global adapter.
  const cacheStorage = deps.cacheStorage !== undefined ? deps.cacheStorage : getCacheStorage();
  if (!cacheStorage) {
    return { removed: [], failed: [], skipped: 0 };
  }

  const names = await cacheStorage.keys();
  const removed: string[] = [];
  const failed: string[] = [];
  let skipped = 0;

  for (const name of names) {
    if (name.startsWith(STAGING_CACHE_PREFIX)) {
      skipped += 1;
      continue;
    }
    const tier = tierOfCacheName(name);
    if (tier !== TIER_DERIVED && tier !== TIER_TRANSIENT) {
      skipped += 1;
      continue;
    }
    try {
      const deleted = await cacheStorage.delete(name);
      if (deleted) {
        removed.push(name);
      } else {
        failed.push(name);
      }
    } catch {
      failed.push(name);
    }
  }

  return { removed, failed, skipped };
}
