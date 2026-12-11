import type { IDBPDatabase } from 'idb';
import { DOWNLOAD_MANIFEST_STORE, openOfflineDb } from './idb-schema';
import { bookCacheName } from './ownership';
import { parseDownloadManifest } from './manifest-types';
import { isRecord } from './guards';
import type {
  DownloadManifest,
  DownloadManifestState,
  DownloadResourceSpec,
} from './manifest-types';

/**
 * IndexedDB access for download manifests (issue #1485).
 *
 * This module deliberately does NOT import `db.ts`: it must be safe to load
 * inside the service worker, where the auth store (zustand) must not be
 * pulled into the SW bundle. It owns its own connection to the same database;
 * schema/version live in `idb-schema.ts`, so both connections agree.
 */

let manifestDb: IDBPDatabase | null = null;

export async function getManifestDb(): Promise<IDBPDatabase> {
  if (!manifestDb) {
    manifestDb = await openOfflineDb();
  }
  return manifestDb;
}

export function closeManifestDb(): void {
  if (manifestDb) {
    manifestDb.close();
    manifestDb = null;
  }
}

export async function getManifest(bookId: string): Promise<DownloadManifest | undefined> {
  const db = await getManifestDb();
  const raw: unknown = await db.get(DOWNLOAD_MANIFEST_STORE, bookId);
  return parseDownloadManifest(raw) ?? undefined;
}

export async function listManifests(): Promise<DownloadManifest[]> {
  const db = await getManifestDb();
  const all = (await db.getAll(DOWNLOAD_MANIFEST_STORE)) as unknown[];
  return all.flatMap((raw) => {
    const parsed = parseDownloadManifest(raw);
    return parsed ? [parsed] : [];
  });
}

export async function listManifestsByState(
  state: DownloadManifestState,
): Promise<DownloadManifest[]> {
  const db = await getManifestDb();
  const rows = (await db.getAllFromIndex(DOWNLOAD_MANIFEST_STORE, 'state', state)) as unknown[];
  return rows.flatMap((raw) => {
    const parsed = parseDownloadManifest(raw);
    return parsed ? [parsed] : [];
  });
}

/**
 * Sweep unparseable rows (corrupt/foreign shapes). Reads and deletions share
 * one transaction so a newer valid row cannot be removed using a stale scan.
 */
export async function sweepInvalidManifests(): Promise<string[]> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const done = tx.done;
  const all = (await tx.store.getAll()) as unknown[];
  const removed: string[] = [];
  const deletions: Promise<unknown>[] = [];
  for (const raw of all) {
    if (parseDownloadManifest(raw) !== null || !isRecord(raw)) continue;
    const bookId = raw.bookId;
    if (typeof bookId !== 'string') continue;
    deletions.push(tx.store.delete(bookId));
    removed.push(bookId);
  }
  await Promise.all([...deletions, done]);
  return removed;
}

/**
 * Atomically replace the current manifest with a fresh staging attempt.
 * Superseded attempts cannot commit/fail the new row; the returned previous
 * row lets the caller clean its attempt-specific caches after publication.
 */
export async function beginDownload(
  bookId: string,
  packageVersion: string,
  expectedBytes: number,
  signal?: AbortSignal,
): Promise<{
  attemptId: string;
  cacheName: string;
  previous: DownloadManifest | undefined;
}> {
  const db = await getManifestDb();
  const attemptId = crypto.randomUUID();
  const cacheName = bookCacheName(bookId, attemptId);
  const now = Date.now();

  const manifest: DownloadManifest = {
    bookId,
    packageVersion,
    attemptId,
    state: 'staging',
    resources: [],
    totalBytes: 0,
    expectedBytes,
    cacheName,
    stagingCacheName: null,
    lastAccess: now,
    createdAt: now,
    updatedAt: now,
  };

  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const done = tx.done;
  let previous: DownloadManifest | undefined;
  try {
    previous = parseDownloadManifest(await tx.store.get(bookId)) ?? undefined;
    signal?.throwIfAborted();
    await Promise.all([tx.store.put(manifest), done]);
  } catch (error) {
    await done.catch(() => undefined);
    throw error;
  }
  return { attemptId, cacheName, previous };
}

/**
 * Atomically publish the written-and-verified attempt. Returns the exact row
 * committed after transaction completion, or undefined when this attempt is
 * no longer the current staging generation.
 */
export async function commitDownload(
  bookId: string,
  attemptId: string,
  resources: DownloadResourceSpec[],
  totalBytes: number,
  signal?: AbortSignal,
): Promise<DownloadManifest | undefined> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const done = tx.done;
  try {
    const existing = parseDownloadManifest(await tx.store.get(bookId));
    if (!existing || existing.attemptId !== attemptId || existing.state !== 'staging') {
      await done;
      return undefined;
    }
    const now = Date.now();
    const updated: DownloadManifest = {
      ...existing,
      state: 'complete',
      resources,
      totalBytes,
      lastAccess: now,
      updatedAt: now,
    };
    signal?.throwIfAborted();
    await Promise.all([tx.store.put(updated), done]);
    return updated;
  } catch (error) {
    await done.catch(() => undefined);
    throw error;
  }
}

/**
 * Atomically record a failed attempt (CAS on attemptId). Only a matching
 * staging row may transition to failed.
 */
export async function failDownload(
  bookId: string,
  attemptId: string,
  code: string,
  message: string,
): Promise<boolean> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const existing = parseDownloadManifest(await tx.store.get(bookId));
  if (!existing || existing.attemptId !== attemptId || existing.state !== 'staging') {
    await tx.done;
    return false;
  }
  const now = Date.now();
  const updated: DownloadManifest = {
    ...existing,
    state: 'failed',
    failure: { code, message, at: now },
    updatedAt: now,
  };
  void tx.store.put(updated);
  await tx.done;
  return true;
}

/** Update lastAccess (LRU heat) for a book, without changing state. */
export async function touchManifest(bookId: string): Promise<void> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const existing = parseDownloadManifest(await tx.store.get(bookId));
  if (!existing) {
    await tx.done;
    return;
  }
  void tx.store.put({ ...existing, lastAccess: Date.now() });
  await tx.done;
}

/** Clear only the matching legacy staging cache reference after cleanup. */
export async function clearStagingReference(
  bookId: string,
  attemptId: string,
  stagingCacheName: string,
): Promise<void> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const existing = parseDownloadManifest(await tx.store.get(bookId));
  if (
    !existing ||
    existing.attemptId !== attemptId ||
    existing.stagingCacheName !== stagingCacheName
  ) {
    await tx.done;
    return;
  }
  void tx.store.put({ ...existing, stagingCacheName: null, updatedAt: Date.now() });
  await tx.done;
}

/** Delete a manifest only while the specified attempt still owns the row. */
export async function removeManifest(bookId: string, attemptId: string): Promise<boolean> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  const existing = parseDownloadManifest(await tx.store.get(bookId));
  if (!existing || existing.attemptId !== attemptId) {
    await tx.done;
    return false;
  }
  await Promise.all([tx.store.delete(bookId), tx.done]);
  return true;
}

/** Test/teardown helper: wipe every manifest. */
export async function clearAllManifests(): Promise<void> {
  const db = await getManifestDb();
  const tx = db.transaction(DOWNLOAD_MANIFEST_STORE, 'readwrite');
  await tx.store.clear();
  await tx.done;
}
