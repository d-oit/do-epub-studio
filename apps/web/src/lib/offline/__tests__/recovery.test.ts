import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getAnnotations, saveAnnotation } from '../annotation-mutations';
import { getProgress, saveProgress } from '../db';
import { useAuthStore } from '@/stores/auth';
import { downloadBookForOffline } from '../download';
import { recoverOfflineStorage } from '../recovery';
import { beginDownload, commitDownload, getManifest } from '../manifest-store';
import { isBookOfflineReady } from '../offline-state';
import { serveBookResource } from '../serving';
import { openOfflineDb } from '../idb-schema';
import { InMemoryCacheStorage } from './mem-cache';
import { resetIndexedDb } from './reset-idb';

const URL_A = 'https://files.example.test/epub/a';
const URL_B = 'https://files.example.test/epub/b';
const HASH = '84d89877f0d4041efb6bf91a16f0248f2fd573e6af05c19f96bedb9f882f7882';

function promiseGate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, release: resolve };
}

describe('offline storage recovery (issue #1485)', () => {
  let caches: InMemoryCacheStorage;

  beforeEach(async () => {
    await resetIndexedDb();
    caches = new InMemoryCacheStorage();
    useAuthStore.setState({ sessionToken: 'test-token' });
  });

  afterEach(() => {
    useAuthStore.setState({ sessionToken: null });
  });

  it('marks interrupted staging attempts failed and removes their generation cache', async () => {
    const { cacheName } = await beginDownload('book-1', 'file-9', 100);
    const staging = await caches.open(cacheName);
    await staging.put(URL_A, new Response('partial'));

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('failed');
    expect(manifest?.failure?.code).toBe('interrupted');
    expect(report.stagingMarkedFailed).toContain('book-1');
    expect(await caches.keys()).not.toContain(cacheName);
  });

  it('removes orphan staging caches with no referencing manifest', async () => {
    const orphan = await caches.open('dl-staging/book-orphan/some-attempt');
    await orphan.put(URL_A, new Response('x'));

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    expect(report.orphanStagingRemoved).toContain('dl-staging/book-orphan/some-attempt');
    expect(await caches.keys()).toEqual([]);
  });

  it('quarantines a complete manifest whose verified resource is missing', async () => {
    const { attemptId, cacheName } = await beginDownload('book-1', 'file-9', 10);
    await commitDownload('book-1', attemptId, [{ url: URL_A, bytes: 10, sha256: HASH }], 10);

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    expect(report.quarantinedBooks).toContain('book-1');
    expect(await getManifest('book-1')).toBeUndefined();
    expect(await caches.keys()).not.toContain(cacheName);
  });

  it('quarantines a complete manifest whose verified resource is corrupt', async () => {
    const { attemptId, cacheName } = await beginDownload('book-1', 'file-9', 10);
    await commitDownload('book-1', attemptId, [{ url: URL_A, bytes: 10, sha256: HASH }], 10);
    const serving = await caches.open(cacheName);
    await serving.put(URL_A, new Response('not-the-hash'));

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    expect(report.quarantinedBooks).toContain('book-1');
    expect(await getManifest('book-1')).toBeUndefined();
    expect(await caches.keys()).not.toContain(cacheName);
  });

  it('keeps a valid legacy cache and removes its leftover staging reference', async () => {
    const { attemptId } = await beginDownload('book-1', 'file-9', 10);
    await commitDownload('book-1', attemptId, [{ url: URL_A, bytes: 10, sha256: HASH }], 10);
    const complete = await getManifest('book-1');
    if (!complete) throw new Error('complete manifest missing');

    const legacyCacheName = 'dl/book-1';
    const legacyStagingCacheName = 'dl-staging/book-1/legacy-attempt';
    const db = await openOfflineDb();
    await db.put('downloadManifests', {
      ...complete,
      cacheName: legacyCacheName,
      stagingCacheName: legacyStagingCacheName,
    });
    db.close();
    const serving = await caches.open(legacyCacheName);
    await serving.put(URL_A, new Response('0123456789'));
    const staging = await caches.open(legacyStagingCacheName);
    await staging.put(URL_B, new Response('leftover'));

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    expect(report.quarantinedBooks).toEqual([]);
    expect(await getManifest('book-1')).toMatchObject({
      state: 'complete',
      cacheName: legacyCacheName,
      stagingCacheName: null,
    });
    expect(await caches.keys()).toContain(legacyCacheName);
    expect(await caches.keys()).not.toContain(legacyStagingCacheName);
    expect(report.repairedStagingRefs).toContain('book-1');
  });

  it('does not let an older verification remove a newly published generation', async () => {
    const older = await beginDownload('book-1', 'file-old', 10);
    await commitDownload('book-1', older.attemptId, [{ url: URL_A, bytes: 10, sha256: HASH }], 10);
    const oldCache = await caches.open(older.cacheName);
    await oldCache.put(URL_A, new Response('corrupt-old'));

    const matchStarted = promiseGate();
    const releaseMatch = promiseGate();
    const originalOpen = caches.open.bind(caches);
    caches.open = async (name: string) => {
      const cache = await originalOpen(name);
      if (name === older.cacheName) {
        const originalMatch = cache.match.bind(cache);
        cache.match = async (request) => {
          const response = await originalMatch(request);
          matchStarted.release();
          await releaseMatch.promise;
          return response;
        };
      }
      return cache;
    };

    const recovery = recoverOfflineStorage({ cacheStorage: caches });
    await matchStarted.promise;
    const newer = await downloadBookForOffline({
      bookId: 'book-1',
      resolveFileUrl: () => Promise.resolve({ url: URL_A, fileId: 'file-new' }),
      fetchImpl: () => Promise.resolve(new Response('newer-bytes')),
      cacheStorage: caches,
    });
    releaseMatch.release();
    const report = await recovery;

    expect(report.quarantinedBooks).toEqual([]);
    expect(newer.attemptId).not.toBe(older.attemptId);
    expect(await isBookOfflineReady('book-1', { cacheStorage: caches })).toBe(true);
    const served = await serveBookResource(new Request(URL_A), { cacheStorage: caches });
    expect(await served?.text()).toBe('newer-bytes');
    expect(await caches.keys()).not.toContain(older.cacheName);
  });

  it('removes orphan generation caches with no current manifest', async () => {
    const orphan = await caches.open('dl/book-orphan/old-attempt');
    await orphan.put(URL_A, new Response('x'));

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    expect(report.orphanBookCachesRemoved).toContain('dl/book-orphan/old-attempt');
    expect(await caches.keys()).toEqual([]);
  });

  it('preserves a complete package and user data during activation recovery', async () => {
    const { attemptId, cacheName } = await beginDownload('book-1', 'file-9', 10);
    await commitDownload('book-1', attemptId, [{ url: URL_A, bytes: 10, sha256: HASH }], 10);
    const completeCache = await caches.open(cacheName);
    await completeCache.put(URL_A, new Response('0123456789'));

    await saveProgress({
      id: 'p1',
      bookId: 'book-1',
      cfi: 'epubcfi(/6/2)',
      percentage: 75,
      lastRead: 1,
      synced: false,
      mutationId: 'mp1',
    });
    await saveAnnotation({
      id: 'a1',
      bookId: 'book-1',
      type: 'highlight',
      cfi: 'epubcfi(/6/2)',
      text: 'retained annotation',
      createdAt: 1,
      synced: false,
      mutationId: 'ma1',
    });

    const report = await recoverOfflineStorage({ cacheStorage: caches });

    expect(report.quarantinedBooks).toEqual([]);
    expect(await getManifest('book-1')).toMatchObject({ state: 'complete', attemptId });
    expect(await isBookOfflineReady('book-1', { cacheStorage: caches })).toBe(true);
    expect(await caches.keys()).toContain(cacheName);
    expect(await getProgress('book-1')).toMatchObject({ id: 'p1', percentage: 75 });
    expect(await getAnnotations('book-1')).toMatchObject([
      { id: 'a1', text: 'retained annotation' },
    ]);
  });
});
