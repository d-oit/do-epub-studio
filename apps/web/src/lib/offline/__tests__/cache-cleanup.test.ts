import { describe, it, expect } from 'vitest';
import { clearDisposableCaches } from '../cache-cleanup';
import { InMemoryCacheStorage } from './mem-cache';

describe('clearDisposableCaches (issue #1615)', () => {
  it('deletes only derived and transient tier caches', async () => {
    const storage = new InMemoryCacheStorage();
    await storage.open('images');
    await storage.open('api-responses');
    await storage.open('external-assets');
    await storage.open('book-content');
    await storage.open('epub');

    const result = await clearDisposableCaches({ cacheStorage: storage });

    expect(result.removed.sort()).toEqual(
      ['api-responses', 'book-content', 'epub', 'external-assets', 'images'].sort(),
    );
    expect(result.failed).toEqual([]);
  });

  it('never removes verified book packages or staging caches', async () => {
    const storage = new InMemoryCacheStorage();
    await storage.open('dl/book-1');
    await storage.open('dl/book-2');
    await storage.open('dl-staging/book-3/attempt-1');
    await storage.open('images');

    const result = await clearDisposableCaches({ cacheStorage: storage });

    expect(result.removed).toEqual(['images']);
    expect(storage.get('dl/book-1')).toBeDefined();
    expect(storage.get('dl/book-2')).toBeDefined();
    expect(storage.get('dl-staging/book-3/attempt-1')).toBeDefined();
    expect(result.skipped).toBe(3);
  });

  it('never removes Workbox precache or unknown cache names', async () => {
    const storage = new InMemoryCacheStorage();
    await storage.open('workbox-precache-v2');
    await storage.open('something-else-entirely');
    await storage.open('api-responses');

    const result = await clearDisposableCaches({ cacheStorage: storage });

    expect(result.removed).toEqual(['api-responses']);
    expect(storage.get('workbox-precache-v2')).toBeDefined();
    expect(storage.get('something-else-entirely')).toBeDefined();
    expect(result.skipped).toBe(2);
  });

  it('reports caches that fail to delete instead of claiming success', async () => {
    const storage = new InMemoryCacheStorage();
    await storage.open('images');
    const failing = {
      open: storage.open.bind(storage),
      keys: storage.keys.bind(storage),
      delete: async (name: string) => {
        if (name === 'images') throw new Error('in use');
        return storage.delete(name);
      },
    };

    const result = await clearDisposableCaches({ cacheStorage: failing });

    expect(result.removed).toEqual([]);
    expect(result.failed).toEqual(['images']);
  });

  it('returns an empty result when CacheStorage is unavailable', async () => {
    const result = await clearDisposableCaches({ cacheStorage: null });
    expect(result).toEqual({ removed: [], failed: [], skipped: 0 });
  });
});
