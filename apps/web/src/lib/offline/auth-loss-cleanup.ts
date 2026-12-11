import { clearAllEncryptedData } from './db';
import type { CacheStorageLike } from './cache';
import type { DownloadManifest } from './manifest-types';
import { BOOK_PACKAGE_CACHE_PREFIX, STAGING_CACHE_PREFIX } from './ownership';

/**
 * Invoked on auth loss (manual or expired 401). Isolated in a standalone
 * module so `lib/api/core.ts` dynamic import never references `lib/offline/db.ts`
 * or `idb` statically or at build time from the app shell.
 *
 * Besides user data, downloaded book packages (attempt-specific/legacy caches
 * and manifests) are removed so a signed-out device does not retain a granted
 * book's content (issue #1485). The manifest/cache layer is imported lazily
 * inside the run so this module stays small at load time.
 */

async function clearOrphanDownloadCaches(
  cacheStorage: CacheStorageLike,
  listManifests: () => Promise<DownloadManifest[]>,
  rememberError: (error: unknown) => void,
): Promise<void> {
  let cacheNames: string[];
  let manifests: DownloadManifest[];
  try {
    cacheNames = await cacheStorage.keys();
    manifests = await listManifests();
  } catch (error) {
    rememberError(error);
    return;
  }

  const referenced = new Set<string>();
  for (const manifest of manifests) {
    referenced.add(manifest.cacheName);
    if (manifest.stagingCacheName) referenced.add(manifest.stagingCacheName);
  }
  for (const cacheName of cacheNames) {
    if (
      (!cacheName.startsWith(BOOK_PACKAGE_CACHE_PREFIX) &&
        !cacheName.startsWith(STAGING_CACHE_PREFIX)) ||
      referenced.has(cacheName)
    ) {
      continue;
    }
    try {
      await cacheStorage.delete(cacheName);
    } catch (error) {
      rememberError(error);
    }
  }
}

export async function clearEncryptedDataOnAuthLoss(): Promise<void> {
  let firstError: unknown;
  let failed = false;
  const rememberError = (error: unknown) => {
    if (failed) return;
    failed = true;
    firstError = error;
  };

  try {
    await clearAllEncryptedData();
  } catch (error) {
    rememberError(error);
  }

  const [{ listManifests, removeManifest }, { deleteDownloadCaches, getCacheStorage }] =
    await Promise.all([import('./manifest-store'), import('./cache')]);
  const cacheStorage = getCacheStorage();
  let manifests: DownloadManifest[];
  try {
    manifests = await listManifests();
  } catch (error) {
    rememberError(error);
    throw firstError;
  }

  for (const manifest of manifests) {
    let removed: boolean;
    try {
      removed = await removeManifest(manifest.bookId, manifest.attemptId);
    } catch (error) {
      rememberError(error);
      continue;
    }
    if (!removed || !cacheStorage) continue;
    try {
      await deleteDownloadCaches(cacheStorage, manifest);
    } catch (error) {
      rememberError(error);
    }
  }

  if (cacheStorage) await clearOrphanDownloadCaches(cacheStorage, listManifests, rememberError);
  if (failed) throw firstError;
}
