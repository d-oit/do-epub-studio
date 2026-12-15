import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { resetLocalReadingData, getPendingSyncWorkCount } from '../local-reset';
import { resetIndexedDb } from './reset-idb';
import { InMemoryCacheStorage } from './mem-cache';
import { addToSyncQueue } from '../db';
import { beginDownload } from '../manifest-store';
import { useAuthStore } from '@/stores/auth';

describe('resetLocalReadingData (issue #1615)', () => {
  beforeEach(async () => {
    // fresh IDB universe per test
    new IDBFactory();
    useAuthStore.setState({ sessionToken: 'test-token' });
    await resetIndexedDb();
  });

  afterAll(async () => {
    await resetIndexedDb();
  });

  it('deletes only the app-owned database, never other databases', async () => {
    const foreign = indexedDB.open('some-other-app-db');
    await new Promise<void>((resolve) => {
      foreign.onsuccess = () => {
        foreign.result.close();
        resolve();
      };
    });

    const storage = new InMemoryCacheStorage();
    await storage.open('dl/book-1');
    await storage.open('workbox-precache-v2');

    const result = await resetLocalReadingData({ cacheStorage: storage });

    expect(result.dbDeleted).toBe(true);
    expect(result.blocked).toBe(false);
    expect(result.dbError).toBeNull();
    expect(result.removedCaches).toEqual(['dl/book-1']);
    // Unknown/protected caches survive.
    expect(storage.get('workbox-precache-v2')).toBeDefined();

    const dbs = await indexedDB.databases();
    expect(dbs.map((d) => d.name)).toContain('some-other-app-db');
    expect(dbs.map((d) => d.name)).not.toContain('do-epub-studio');
  });

  it('reports the pending sync work observed at reset time', async () => {
    await addToSyncQueue({
      id: 'q-1',
      type: 'progress',
      payload: { bookId: 'b1', progressPercent: 10, revision: 1 },
      mutationId: 'm-1',
      createdAt: 1,
      attempts: 0,
    });

    expect(await getPendingSyncWorkCount()).toBe(1);

    const result = await resetLocalReadingData({ cacheStorage: new InMemoryCacheStorage() });
    expect(result.pendingWork).toBe(1);
    expect(result.dbDeleted).toBe(true);

    // The queue itself is wiped with the database.
    expect(await getPendingSyncWorkCount()).toBe(0);
  });

  it('reports blocked instead of success when another connection holds the database', async () => {
    // A second, still-open connection blocks deleteDatabase.
    const holder = indexedDB.open('do-epub-studio');
    await new Promise<void>((resolve) => {
      holder.onsuccess = () => resolve();
    });

    const result = await resetLocalReadingData({ cacheStorage: new InMemoryCacheStorage() });

    expect(result.blocked).toBe(true);
    expect(result.dbDeleted).toBe(false);
    expect(result.failedCaches).toEqual([]);

    holder.result.close();
  });

  it('sweeps staging and derived caches together with book packages', async () => {
    const storage = new InMemoryCacheStorage();
    await storage.open('dl/book-1');
    await storage.open('dl-staging/book-2/attempt-1');
    await storage.open('images');
    await storage.open('external-assets');

    const result = await resetLocalReadingData({ cacheStorage: storage });

    expect(result.removedCaches.sort()).toEqual(
      ['dl/book-1', 'dl-staging/book-2/attempt-1', 'external-assets', 'images'].sort(),
    );
    expect(result.failedCaches).toEqual([]);
  });

  it('reports caches that fail to delete', async () => {
    const storage = new InMemoryCacheStorage();
    await storage.open('dl/book-1');
    await storage.open('images');
    const failing = {
      open: storage.open.bind(storage),
      keys: storage.keys.bind(storage),
      delete: async (name: string) => {
        if (name === 'dl/book-1') throw new Error('in use');
        return storage.delete(name);
      },
    };

    const result = await resetLocalReadingData({ cacheStorage: failing });

    expect(result.dbDeleted).toBe(true);
    expect(result.removedCaches).toEqual(['images']);
    expect(result.failedCaches).toEqual(['dl/book-1']);
  });

  it('handles a download manifest lifecycle before reset without leaking', async () => {
    await beginDownload('book-x', 'file-1', 1024);
    const storage = new InMemoryCacheStorage();

    const result = await resetLocalReadingData({ cacheStorage: storage });
    expect(result.dbDeleted).toBe(true);
    expect(await getPendingSyncWorkCount()).toBe(0);
  });
});
