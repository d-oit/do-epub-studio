import { getCacheStorage, type CacheStorageLike } from './cache';
import {
  BOOK_PACKAGE_CACHE_PREFIX,
  STAGING_CACHE_PREFIX,
  tierOfCacheName,
  TIER_DERIVED,
  TIER_TRANSIENT,
} from './ownership';
import { failDownload, listManifests, removeManifest } from './manifest-store';
import { getStorageEstimate } from './storage-policy';
import type { DownloadManifest } from './manifest-types';

/**
 * Quota-aware storage eviction (issue #1485).
 *
 * Rules:
 * - User data (annotations/progress/…) is never considered.
 * - Staging caches (incomplete downloads) are removed first; the referencing
 *   manifest is marked failed so a partial download can never be exposed as
 *   complete.
 * - Transient then derived caches are cleared wholesale.
 * - Complete book packages are evicted book-by-book in LRU order (oldest
 *   lastAccess first) — only after cheaper tiers are exhausted.
 */

export const EVICTION_THRESHOLD_RATIO = 0.85;
export const EVICTION_TARGET_RATIO = 0.7;

export interface EvictionResult {
  /** Estimated bytes freed (exact for books; counted cache clears otherwise). */
  freedBytes: number;
  evictedBooks: string[];
  removedCaches: string[];
  usageRatioAfter: number | null;
}

export interface EvictionDeps {
  cacheStorage?: CacheStorageLike;
  estimate?: () => Promise<{ usage: number; quota: number } | null>;
  manifests?: () => Promise<DownloadManifest[]>;
}

interface UsageSnapshot {
  usage: number;
  quota: number;
  ratio: number;
}

async function snapshotUsage(deps: EvictionDeps): Promise<UsageSnapshot | null> {
  const estimate = deps.estimate ?? getStorageEstimate;
  const est = await estimate();
  if (!est || est.quota <= 0) return null;
  return { usage: est.usage, quota: est.quota, ratio: est.usage / est.quota };
}

function cacheTierScore(cacheName: string): number {
  const tier = tierOfCacheName(cacheName);
  if (tier === TIER_TRANSIENT) return 1;
  if (tier === TIER_DERIVED) return 2;
  return 4;
}

function isDownloadCacheName(cacheName: string): boolean {
  return (
    cacheName.startsWith(BOOK_PACKAGE_CACHE_PREFIX) || cacheName.startsWith(STAGING_CACHE_PREFIX)
  );
}

/**
 * Remove evictable storage until `shouldContinue` returns false (or nothing
 * disposable is left). Returns what was removed.
 */
export async function evictWhile(
  shouldContinue: (ctx: { freedBytes: number; usageRatio: number | null }) => boolean,
  deps: EvictionDeps = {},
): Promise<EvictionResult> {
  const cacheStorage = deps.cacheStorage ?? getCacheStorage();
  const result: EvictionResult = {
    freedBytes: 0,
    evictedBooks: [],
    removedCaches: [],
    usageRatioAfter: null,
  };

  if (!cacheStorage) return result;

  const cacheNames = await cacheStorage.keys();
  const allManifests = await (deps.manifests ?? listManifests)();
  const stagingByCacheName = new Map<string, DownloadManifest>();
  const referencedDownloadCaches = new Set<string>();
  const completeBooks = allManifests
    .filter((manifest) => manifest.state === 'complete')
    .sort((a, b) => a.lastAccess - b.lastAccess);

  for (const manifest of allManifests) {
    if (manifest.state === 'staging') {
      const cacheName = manifest.stagingCacheName ?? manifest.cacheName;
      stagingByCacheName.set(cacheName, manifest);
      referencedDownloadCaches.add(cacheName);
      if (manifest.stagingCacheName) {
        referencedDownloadCaches.add(manifest.stagingCacheName);
      }
    } else if (manifest.state === 'complete') {
      referencedDownloadCaches.add(manifest.cacheName);
      if (manifest.stagingCacheName) {
        referencedDownloadCaches.add(manifest.stagingCacheName);
      }
    }
  }

  // Download orphans and current staging caches are cheapest; only the latter
  // require their manifest CAS to succeed before physical deletion.
  const disposableDownloadCaches = cacheNames.filter(
    (name) =>
      isDownloadCacheName(name) &&
      (stagingByCacheName.has(name) || !referencedDownloadCaches.has(name)),
  );
  const nonBookCaches = cacheNames
    .filter((name) => !isDownloadCacheName(name) && cacheTierScore(name) < 3)
    .sort((a, b) => cacheTierScore(a) - cacheTierScore(b));

  let usage = await snapshotUsage(deps);
  for (const name of disposableDownloadCaches) {
    const ctx = { freedBytes: result.freedBytes, usageRatio: usage ? usage.ratio : null };
    if (!shouldContinue(ctx)) break;
    try {
      const staged = stagingByCacheName.get(name);
      if (
        staged &&
        !(await failDownload(
          staged.bookId,
          staged.attemptId,
          'evicted',
          'Staging cache evicted under quota pressure',
        ))
      ) {
        usage = await snapshotUsage(deps);
        continue;
      }
      if (await cacheStorage.delete(name)) result.removedCaches.push(name);
    } catch {
      // Stale CAS or storage failures must not claim bytes freed.
    }
    usage = await snapshotUsage(deps);
  }

  for (const name of nonBookCaches) {
    const ctx = { freedBytes: result.freedBytes, usageRatio: usage ? usage.ratio : null };
    if (!shouldContinue(ctx)) break;
    try {
      if (await cacheStorage.delete(name)) result.removedCaches.push(name);
    } catch {
      // Skip caches that fail to delete (in use); try the rest.
    }
    usage = await snapshotUsage(deps);
  }

  for (const manifest of completeBooks) {
    const ctx = { freedBytes: result.freedBytes, usageRatio: usage ? usage.ratio : null };
    if (!shouldContinue(ctx)) break;
    try {
      if (!(await removeManifest(manifest.bookId, manifest.attemptId))) {
        usage = await snapshotUsage(deps);
        continue;
      }
      result.evictedBooks.push(manifest.bookId);
      if (await cacheStorage.delete(manifest.cacheName)) {
        result.freedBytes += manifest.totalBytes;
        result.removedCaches.push(manifest.cacheName);
      }
    } catch {
      // Continue without claiming bytes freed when the CAS or delete fails.
    }
    usage = await snapshotUsage(deps);
  }

  result.usageRatioAfter = usage ? usage.ratio : null;
  return result;
}

/**
 * Proactively make room for `bytesNeeded` before a download writes: evict
 * until projected usage (current + bytesNeeded) sits back under the threshold.
 * Best-effort — a real write may still fail with QuotaExceededError, which
 * the download engine treats as a rollback-triggering error.
 */
export async function prepareSpaceFor(
  bytesNeeded: number,
  deps: EvictionDeps = {},
): Promise<EvictionResult> {
  const usage = await snapshotUsage(deps);
  if (!usage) return { freedBytes: 0, evictedBooks: [], removedCaches: [], usageRatioAfter: null };

  const headroom = usage.quota * EVICTION_THRESHOLD_RATIO - (usage.usage + bytesNeeded);
  if (headroom >= 0) {
    return { freedBytes: 0, evictedBooks: [], removedCaches: [], usageRatioAfter: usage.ratio };
  }

  const needed = -headroom;
  const targetRatio = Math.max(usage.ratio - needed / usage.quota, 0);
  const result = await evictWhile(
    ({ usageRatio, freedBytes }) =>
      usageRatio === null ? freedBytes < needed : usageRatio > targetRatio,
    deps,
  );
  const after = await snapshotUsage(deps);
  return { ...result, usageRatioAfter: after ? after.ratio : null };
}

/** Full eviction sweep used by the service worker's quota guard. */
export async function evictToThreshold(deps: EvictionDeps = {}): Promise<EvictionResult> {
  const usage = await snapshotUsage(deps);
  if (!usage) return { freedBytes: 0, evictedBooks: [], removedCaches: [], usageRatioAfter: null };
  return evictWhile((ctx) => (ctx.usageRatio ?? usage.ratio) > EVICTION_TARGET_RATIO, deps);
}
