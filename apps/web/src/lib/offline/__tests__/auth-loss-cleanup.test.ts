import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { clearEncryptedDataOnAuthLoss } from '../auth-loss-cleanup';
import { saveProgress, getProgress } from '../db';
import { beginDownload, commitDownload, getManifest } from '../manifest-store';
import { downloadBookForOffline } from '../download';
import { isBookOfflineReady } from '../offline-state';
import { InMemoryCacheStorage } from './mem-cache';
import { resetIndexedDb } from './reset-idb';
import { useAuthStore } from '@/stores/auth';

const URL = 'https://files.example.test/epub/a';
const HASH = 'a'.repeat(64);

function promiseGate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, release: resolve };
}

describe('auth-loss cleanup (issue #1485)', () => {
  let caches: InMemoryCacheStorage;
  let originalCaches: unknown;

  beforeEach(async () => {
    await resetIndexedDb();
    useAuthStore.setState({ sessionToken: 'test-token' });
    caches = new InMemoryCacheStorage();
    originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches')?.value;
    Object.defineProperty(globalThis, 'caches', {
      value: caches,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'caches', {
      value: originalCaches,
      writable: true,
      configurable: true,
    });
    useAuthStore.setState({ sessionToken: null });
  });

  it('clears user data, manifests, and orphaned download caches on logout', async () => {
    await saveProgress({
      id: 'p1',
      bookId: 'b1',
      cfi: 'epubcfi(/6/1)',
      percentage: 50,
      lastRead: 1,
      synced: false,
      mutationId: 'm1',
    });

    const { attemptId, cacheName } = await beginDownload('book-1', 'file-9', 10);
    await commitDownload('book-1', attemptId, [{ url: URL, bytes: 10, sha256: HASH }], 10);
    const serving = await caches.open(cacheName);
    await serving.put(URL, new Response('0123456789'));
    await caches.open('dl/orphan/attempt');
    await caches.open('dl-staging/orphan');
    await caches.open('images');

    await clearEncryptedDataOnAuthLoss();

    expect(await getProgress('b1')).toBeUndefined();
    expect(await getManifest('book-1')).toBeUndefined();
    expect(await caches.keys()).toEqual(['images']);
  });

  it('continues manifest removal after a cache deletion failure, then reports it', async () => {
    const first = await beginDownload('book-1', 'file-1', 10);
    await commitDownload('book-1', first.attemptId, [], 0);
    const second = await beginDownload('book-2', 'file-2', 10);
    await commitDownload('book-2', second.attemptId, [], 0);
    await caches.open(first.cacheName);
    await caches.open(second.cacheName);
    const originalDelete = caches.delete.bind(caches);
    caches.delete = async (name: string) => {
      if (name === first.cacheName) throw new Error('CacheStorage blocked');
      return originalDelete(name);
    };

    await expect(clearEncryptedDataOnAuthLoss()).rejects.toThrow('CacheStorage blocked');

    expect(await getManifest('book-1')).toBeUndefined();
    expect(await getManifest('book-2')).toBeUndefined();
    expect(await caches.keys()).toContain(first.cacheName);
    expect(await caches.keys()).not.toContain(second.cacheName);
  });

  it('does not resurrect a written generation after auth-loss cancellation', async () => {
    const writeFinished = promiseGate();
    const releaseWrite = promiseGate();
    const originalOpen = caches.open.bind(caches);
    let cacheName: string | undefined;
    caches.open = async (name: string) => {
      const cache = await originalOpen(name);
      if (name.startsWith('dl/')) {
        cacheName = name;
        const originalPut = cache.put.bind(cache);
        cache.put = async (request, response) => {
          await originalPut(request, response);
          writeFinished.release();
          await releaseWrite.promise;
        };
      }
      return cache;
    };

    const controller = new AbortController();
    const download = downloadBookForOffline({
      bookId: 'book-race',
      resolveFileUrl: () => Promise.resolve({ url: URL, fileId: 'file-race', fileSize: 10 }),
      fetchImpl: () => Promise.resolve(new Response('0123456789')),
      cacheStorage: caches,
      signal: controller.signal,
    });
    await writeFinished.promise;
    if (!cacheName) throw new Error('Attempt cache was not opened');

    controller.abort();
    await clearEncryptedDataOnAuthLoss();
    releaseWrite.release();

    await expect(download).rejects.toMatchObject({ code: 'canceled' });
    expect(await getManifest('book-race')).toBeUndefined();
    expect(await caches.keys()).not.toContain(cacheName);
    expect(await isBookOfflineReady('book-race', { cacheStorage: caches })).toBe(false);
  });
});
