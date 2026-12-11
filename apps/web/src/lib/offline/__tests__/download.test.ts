import { describe, it, expect, beforeEach } from 'vitest';
import { downloadBookForOffline } from '../download';
import { beginDownload, getManifest } from '../manifest-store';
import { isBookOfflineReady } from '../offline-state';
import { serveBookResource } from '../serving';
import { InMemoryCacheStorage } from './mem-cache';
import { resetIndexedDb } from './reset-idb';
import type { CacheStorageLike } from '../cache';

const BODY = new TextEncoder().encode('epub-bytes-0123456789').buffer;
const URL = 'https://files.example.test/epub/abc123';
const FILE_ID = 'file-abc123';

function makeFetch(response: Response, opt: { throwOnce?: Error } = {}) {
  let thrown = false;
  return () => {
    if (opt.throwOnce && !thrown) {
      thrown = true;
      throw opt.throwOnce;
    }
    return Promise.resolve(response.clone());
  };
}

function promiseGate() {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  return { promise, release: resolve, fail: reject };
}

describe('offline download engine (issue #1485)', () => {
  let caches: InMemoryCacheStorage;

  beforeEach(async () => {
    await resetIndexedDb();
    caches = new InMemoryCacheStorage();
  });

  function opts(
    overrides: Partial<{
      bookId: string;
      resolveFileUrl: () => Promise<{ url: string; fileId?: string; fileSize?: number }>;
      fetchImpl: typeof fetch;
      cacheStorage: CacheStorageLike;
      signal?: AbortSignal;
      onProgress?: (received: number, total: number) => void;
    }> = {},
  ) {
    return {
      bookId: 'book-1',
      resolveFileUrl: () =>
        Promise.resolve({ url: URL, fileId: FILE_ID, fileSize: BODY.byteLength }),
      fetchImpl: makeFetch(new Response(BODY)),
      cacheStorage: caches,
      ...overrides,
    };
  }

  it('publishes readiness only after the generation cache write completes', async () => {
    const putStarted = promiseGate();
    const releasePut = promiseGate();
    const originalOpen = caches.open.bind(caches);
    caches.open = async (name: string) => {
      const cache = await originalOpen(name);
      if (name.startsWith('dl/')) {
        const originalPut = cache.put.bind(cache);
        cache.put = async (request, response) => {
          await originalPut(request, response);
          putStarted.release();
          await releasePut.promise;
        };
      }
      return cache;
    };

    const download = downloadBookForOffline(opts());
    await putStarted.promise;

    expect(await isBookOfflineReady('book-1', { cacheStorage: caches })).toBe(false);
    expect(await serveBookResource(new Request(URL), { cacheStorage: caches })).toBeUndefined();

    releasePut.release();
    const manifest = await download;
    expect(manifest.state).toBe('complete');
    expect(await isBookOfflineReady('book-1', { cacheStorage: caches })).toBe(true);
    const served = await serveBookResource(new Request(URL), { cacheStorage: caches });
    if (!served) throw new Error('Expected verified package response');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(BODY));
  });

  it('keeps a newer same-size package when an older generation write fails', async () => {
    const attemptAPutStarted = promiseGate();
    const rejectAttemptAPut = promiseGate();
    const bodyA = new TextEncoder().encode('attempt-A');
    const bodyB = new TextEncoder().encode('attempt-B');
    let attemptACacheName: string | undefined;
    const attemptACaches: CacheStorageLike = {
      open: async (name) => {
        const cache = await caches.open(name);
        if (name.startsWith('dl/')) {
          attemptACacheName = name;
          cache.put = async () => {
            attemptAPutStarted.release();
            await rejectAttemptAPut.promise;
            throw new DOMException('quota', 'QuotaExceededError');
          };
        }
        return cache;
      },
      keys: () => caches.keys(),
      delete: (name) => caches.delete(name),
    };
    const attemptA = downloadBookForOffline(
      opts({
        cacheStorage: attemptACaches,
        resolveFileUrl: () =>
          Promise.resolve({ url: URL, fileId: FILE_ID, fileSize: bodyA.byteLength }),
        fetchImpl: () => Promise.resolve(new Response(bodyA)),
      }),
    );

    await attemptAPutStarted.promise;
    if (!attemptACacheName) throw new Error('Attempt A cache was not opened');
    const failedCacheName = attemptACacheName;
    const manifestB = await downloadBookForOffline(
      opts({
        resolveFileUrl: () =>
          Promise.resolve({ url: URL, fileId: FILE_ID, fileSize: bodyB.byteLength }),
        fetchImpl: () => Promise.resolve(new Response(bodyB)),
      }),
    );
    expect(manifestB.cacheName).not.toBe(failedCacheName);
    expect(await isBookOfflineReady('book-1', { cacheStorage: caches })).toBe(true);
    const servedB = await serveBookResource(new Request(URL), { cacheStorage: caches });
    expect(await servedB?.text()).toBe('attempt-B');

    rejectAttemptAPut.fail(new DOMException('quota', 'QuotaExceededError'));
    await expect(attemptA).rejects.toMatchObject({ code: 'quota' });

    expect(await caches.keys()).not.toContain(failedCacheName);
    expect(await isBookOfflineReady('book-1', { cacheStorage: caches })).toBe(true);
    const stillServedB = await serveBookResource(new Request(URL), { cacheStorage: caches });
    expect(await stillServedB?.text()).toBe('attempt-B');
  });

  it('downloads, verifies, and commits a complete manifest with a serving cache', async () => {
    const manifest = await downloadBookForOffline(opts());

    expect(manifest.state).toBe('complete');
    expect(manifest.packageVersion).toBe(FILE_ID);
    expect(manifest.totalBytes).toBe(BODY.byteLength);
    expect(manifest.resources).toHaveLength(1);
    expect(manifest.resources[0]?.url).toBe(URL);
    expect(manifest.resources[0]?.bytes).toBe(BODY.byteLength);
    expect(manifest.resources[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.cacheName).toMatch(/^dl\/book-1\/.+$/);
    expect(manifest.stagingCacheName).toBeNull();

    const finalCache = caches.get(manifest.cacheName);
    expect(finalCache?.has(URL)).toBe(true);

    await expect(isBookOfflineReady('book-1', { cacheStorage: caches })).resolves.toBe(true);
  });

  it('rolls back atomically when the fetch stage hits a quota error', async () => {
    const quota = new DOMException('quota', 'QuotaExceededError');
    await expect(
      downloadBookForOffline(
        opts({ fetchImpl: makeFetch(new Response(BODY), { throwOnce: quota }) }),
      ),
    ).rejects.toMatchObject({ code: 'quota' });

    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('failed');
    expect(manifest?.failure?.code).toBe('quota');
    expect(manifest?.resources).toEqual([]);
    expect(manifest?.totalBytes).toBe(0);
    await expect(caches.keys()).resolves.toEqual([]);
    await expect(isBookOfflineReady('book-1', { cacheStorage: caches })).resolves.toBe(false);
  });

  it('rolls back atomically when the generation cache write hits a quota error', async () => {
    const original = caches.open.bind(caches);
    caches.open = async (name: string) => {
      const cache = await original(name);
      if (name.startsWith('dl/')) {
        cache.put = () => Promise.reject(new DOMException('quota', 'QuotaExceededError'));
      }
      return cache;
    };

    await expect(downloadBookForOffline(opts())).rejects.toMatchObject({ code: 'quota' });
    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('failed');
    expect(manifest?.failure?.code).toBe('quota');
    await expect(caches.keys()).resolves.toEqual([]);
  });

  it('fails with integrity error when the server size contradicts the body', async () => {
    await expect(
      downloadBookForOffline(
        opts({
          resolveFileUrl: () => Promise.resolve({ url: URL, fileId: FILE_ID, fileSize: 99999 }),
        }),
      ),
    ).rejects.toMatchObject({ code: 'integrity' });

    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('failed');
    expect(manifest?.failure?.code).toBe('integrity');
    await expect(caches.keys()).resolves.toEqual([]);
  });

  it('fails with integrity error when the stored generation bytes are corrupted', async () => {
    const original = caches.open.bind(caches);
    caches.open = async (name: string) => {
      const cache = await original(name);
      if (name.startsWith('dl/')) {
        cache.corruptOnPut();
      }
      return cache;
    };

    await expect(downloadBookForOffline(opts())).rejects.toMatchObject({ code: 'integrity' });
    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('failed');
    expect(manifest?.failure?.code).toBe('integrity');
    await expect(caches.keys()).resolves.toEqual([]);
  });

  it('never commits a stale attempt when superseded during fetch', async () => {
    const fetchStarted = promiseGate();
    const releaseFetch = promiseGate();
    const attemptA = downloadBookForOffline(
      opts({
        fetchImpl: async () => {
          fetchStarted.release();
          await releaseFetch.promise;
          return new Response(BODY);
        },
      }),
    );

    await fetchStarted.promise;
    await beginDownload('book-1', 'file-new', 0);
    releaseFetch.release();

    await expect(attemptA).rejects.toMatchObject({ code: 'race' });
    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('staging');
    expect(manifest?.packageVersion).toBe('file-new');
    await expect(caches.keys()).resolves.toEqual([]);
  });

  it('rejects partial content even when the file size is unknown', async () => {
    await expect(
      downloadBookForOffline(
        opts({
          resolveFileUrl: () => Promise.resolve({ url: URL, fileId: FILE_ID }),
          fetchImpl: () => Promise.resolve(new Response(BODY, { status: 206 })),
        }),
      ),
    ).rejects.toMatchObject({
      code: 'network',
      message: 'Download failed with status 206',
    });
    expect((await getManifest('book-1'))?.state).toBe('failed');
    await expect(isBookOfflineReady('book-1', { cacheStorage: caches })).resolves.toBe(false);
  });

  it('rejects an empty EPUB response as an integrity error', async () => {
    await expect(
      downloadBookForOffline(
        opts({
          resolveFileUrl: () => Promise.resolve({ url: URL, fileId: FILE_ID }),
          fetchImpl: () => Promise.resolve(new Response(null)),
        }),
      ),
    ).rejects.toMatchObject({ code: 'integrity', message: 'Empty EPUB download' });
    expect((await getManifest('book-1'))?.state).toBe('failed');
    await expect(isBookOfflineReady('book-1', { cacheStorage: caches })).resolves.toBe(false);
  });

  it('fails with network error on non-200 response and rolls back', async () => {
    await expect(
      downloadBookForOffline(
        opts({ fetchImpl: () => Promise.resolve(new Response('nope', { status: 503 })) }),
      ),
    ).rejects.toMatchObject({ code: 'network' });
    const manifest = await getManifest('book-1');
    expect(manifest?.state).toBe('failed');
    expect(manifest?.failure?.code).toBe('network');
    await expect(caches.keys()).resolves.toEqual([]);
  });

  it('maps 401 from file-url resolution to unauthorized error', async () => {
    const unauthorized = Object.assign(new Error('Forbidden'), { status: 403 });
    await expect(
      downloadBookForOffline(
        opts({
          resolveFileUrl: () => {
            throw unauthorized;
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await getManifest('book-1')).toBeUndefined();
    await expect(caches.keys()).resolves.toEqual([]);
  });
});
