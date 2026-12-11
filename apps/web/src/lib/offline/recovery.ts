import { deleteDownloadCaches, getCacheStorage, type CacheStorageLike } from './cache';
import {
  clearStagingReference,
  failDownload,
  getManifest,
  listManifests,
  removeManifest,
  sweepInvalidManifests,
} from './manifest-store';
import { hashesEqual, verifyResponseBody } from './integrity';
import type { DownloadManifest } from './manifest-types';

/**
 * Deterministic recovery/reconciliation for offline storage (issue #1485).
 *
 * Runs at service-worker activation and app start. It converges every
 * interrupted state to a consistent one:
 * - staging attempts → marked failed; after their CAS succeeds, their owned
 *   attempt and legacy staging caches are deleted;
 * - orphan `dl/` and `dl-staging/` namespaces → removed;
 * - unparseable manifest rows → removed, leaving their caches for orphan cleanup;
 * - complete manifests with missing or corrupt resources → removed by attempt
 *   CAS and their associated caches cleaned up.
 */

export interface RecoveryReport {
  scannedManifests: number;
  stagingMarkedFailed: string[];
  orphanStagingRemoved: string[];
  quarantinedBooks: string[];
  invalidRowsRemoved: string[];
  orphanBookCachesRemoved: string[];
  repairedStagingRefs: string[];
}

export interface RecoveryDeps {
  cacheStorage?: CacheStorageLike;
}

async function verifyManifestResources(
  cacheStorage: CacheStorageLike,
  manifest: DownloadManifest,
): Promise<boolean> {
  if (manifest.resources.length === 0) return false;

  const cache = await cacheStorage.open(manifest.cacheName);
  for (const resource of manifest.resources) {
    const cached = await cache.match(resource.url);
    if (!cached) return false;
    const { sha256, bytes } = await verifyResponseBody(cached.clone());
    if (bytes !== resource.bytes || !hashesEqual(sha256, resource.sha256)) return false;
  }
  return true;
}

async function deleteCacheIfAbsentOrDeleted(
  cacheStorage: CacheStorageLike,
  cacheName: string,
): Promise<boolean> {
  try {
    await cacheStorage.delete(cacheName);
    return true;
  } catch {
    return false;
  }
}

export async function recoverOfflineStorage(deps: RecoveryDeps = {}): Promise<RecoveryReport> {
  const cacheStorage = deps.cacheStorage ?? getCacheStorage();
  const report: RecoveryReport = {
    scannedManifests: 0,
    stagingMarkedFailed: [],
    orphanStagingRemoved: [],
    quarantinedBooks: [],
    invalidRowsRemoved: [],
    orphanBookCachesRemoved: [],
    repairedStagingRefs: [],
  };

  report.invalidRowsRemoved = await sweepInvalidManifests();
  const manifests = await listManifests();
  report.scannedManifests = manifests.length;

  // A failed staging CAS means another generation owns the row and its caches.
  for (const manifest of manifests) {
    if (manifest.state !== 'staging') continue;
    const marked = await failDownload(
      manifest.bookId,
      manifest.attemptId,
      'interrupted',
      'Download interrupted; marked failed by recovery',
    );
    if (!marked) continue;
    report.stagingMarkedFailed.push(manifest.bookId);
    if (!cacheStorage) continue;

    const cacheDeleted = await deleteCacheIfAbsentOrDeleted(cacheStorage, manifest.cacheName);
    const stagingCacheName = manifest.stagingCacheName;
    if (!stagingCacheName) continue;
    const stagingDeleted =
      stagingCacheName === manifest.cacheName
        ? cacheDeleted
        : await deleteCacheIfAbsentOrDeleted(cacheStorage, stagingCacheName);
    if (!stagingDeleted) continue;
    try {
      await clearStagingReference(manifest.bookId, manifest.attemptId, stagingCacheName);
      const updated = await getManifest(manifest.bookId);
      if (updated?.attemptId === manifest.attemptId && updated.stagingCacheName === null) {
        report.repairedStagingRefs.push(manifest.bookId);
      }
    } catch {
      // The stale legacy reference can be retried on the next recovery pass.
    }
  }

  if (!cacheStorage) return report;

  // This census follows the initial manifest snapshot and is used only for
  // exact-name verification; parsing book ids would alias generations.
  const cacheNames = new Set(await cacheStorage.keys());

  for (const manifest of manifests) {
    if (manifest.state !== 'complete') continue;

    let verified = false;
    if (cacheNames.has(manifest.cacheName)) {
      try {
        verified = await verifyManifestResources(cacheStorage, manifest);
      } catch {
        // A storage read failure is inconclusive, not evidence of corruption.
        continue;
      }
    }

    if (!verified) {
      let removed: boolean;
      try {
        removed = await removeManifest(manifest.bookId, manifest.attemptId);
      } catch {
        continue;
      }
      if (!removed) continue;
      report.quarantinedBooks.push(manifest.bookId);
      try {
        await deleteDownloadCaches(cacheStorage, manifest);
      } catch {
        // The missing manifest prevents false readiness; orphan cleanup retries.
      }
      continue;
    }

    const stagingCacheName = manifest.stagingCacheName;
    if (!stagingCacheName) continue;
    if (!(await deleteCacheIfAbsentOrDeleted(cacheStorage, stagingCacheName))) continue;
    try {
      await clearStagingReference(manifest.bookId, manifest.attemptId, stagingCacheName);
      const updated = await getManifest(manifest.bookId);
      if (updated?.attemptId === manifest.attemptId && updated.stagingCacheName === null) {
        report.repairedStagingRefs.push(manifest.bookId);
      }
    } catch {
      // Keep the reference for a later cleanup pass.
    }
  }

  // Take names first, then a fresh manifest snapshot. Any cache deleted below
  // is unreferenced by the rows current after this census.
  const orphanCacheNames = await cacheStorage.keys();
  const currentManifests = await listManifests();
  const referencedCacheNames = new Set<string>();
  for (const manifest of currentManifests) {
    if (manifest.state !== 'staging' && manifest.state !== 'complete') continue;
    referencedCacheNames.add(manifest.cacheName);
    if (manifest.stagingCacheName) referencedCacheNames.add(manifest.stagingCacheName);
  }

  for (const cacheName of orphanCacheNames) {
    if (referencedCacheNames.has(cacheName)) continue;
    const isStaging = cacheName.startsWith('dl-staging/');
    if (!isStaging && !cacheName.startsWith('dl/')) continue;
    try {
      if (!(await cacheStorage.delete(cacheName))) continue;
      if (isStaging) report.orphanStagingRemoved.push(cacheName);
      else report.orphanBookCachesRemoved.push(cacheName);
    } catch {
      // Failed physical deletes remain eligible on the next recovery pass.
    }
  }

  return report;
}
