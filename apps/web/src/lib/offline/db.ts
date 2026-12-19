import type { IDBPDatabase } from 'idb';
import { openOfflineDb, USER_DATA_STORES } from './idb-schema';

import { encryptJSON, decryptJSON } from './crypto';
import { useAuthStore } from '@/stores/auth';
import type {
  BookFileEntry,
  ConflictRecord,
  GlossaryCache,
  PermissionCache,
  ProgressEntry,
  ReadingInsightEntry,
  SyncQueueItem,
} from './types';

// Persisted record shapes live in the leaf `./types` module; re-exported here
// so the 30+ modules importing them from `./db` keep working unchanged.
export * from './types';

let dbInstance: IDBPDatabase | null = null;
let tokenOverride: string | null = null;

function token(): string | null {
  if (tokenOverride) return tokenOverride;
  return useAuthStore.getState().sessionToken ?? null;
}

/**
 * Capture the session token that owns a sensitive local write.
 *
 * Callers re-check the captured token with `assertSessionToken` after every
 * await and immediately before the IndexedDB write, so a write that started
 * under a session cannot commit after that session ended (S1/GOAP-1002).
 */
export function captureSessionToken(): string {
  const current = token();
  if (!current) throw new Error('Authentication required for sensitive offline storage');
  return current;
}

/** Reject a sensitive write whose owning session is no longer current. */
export function assertSessionToken(expectedToken: string): void {
  if (expectedToken && token() === expectedToken) return;
  const error = new Error('Session expired');
  (error as Error & { status?: number }).status = 401;
  throw error;
}

export function setTokenOverride(mockToken: string | null): void {
  tokenOverride = mockToken;
}

export async function encryptEntry<T extends object>(
  entry: T,
  plaintextKeys: readonly (keyof T)[],
): Promise<Record<string, unknown>> {
  const t = captureSessionToken();

  const plaintext: Record<string, unknown> = {};
  const sensitive: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(entry)) {
    if ((plaintextKeys as readonly string[]).includes(key)) {
      plaintext[key] = value;
    } else {
      sensitive[key] = value;
    }
  }

  return {
    ...plaintext,
    encryptedPayload: await encryptJSON(sensitive, t),
  };
}

export async function decryptEntry<T>(
  stored: Record<string, unknown>,
  plaintextKeys: readonly (keyof T)[],
): Promise<T | null> {
  const t = token();
  const payload = stored.encryptedPayload;

  if (typeof payload === 'string') {
    if (!t) return null;
    try {
      const decrypted = await decryptJSON<Record<string, unknown>>(payload, t);
      const result: Record<string, unknown> = {};
      for (const key of plaintextKeys as readonly string[]) {
        const val = key in stored ? stored[key] : undefined;
        if (val !== undefined) result[key] = val;
      }
      return { ...result, ...decrypted } as T;
    } catch {
      return null;
    }
  }

  // No encrypted payload: only a record consisting solely of plaintext keys is
  // safe to surface. Any extra field means sensitive data was persisted in the
  // clear (legacy/corrupt row), so refuse the fail-open plaintext fallback.
  const sensitiveKeysPresent = Object.keys(stored).some(
    (key) => key !== 'encryptedPayload' && !(plaintextKeys as readonly string[]).includes(key),
  );
  if (sensitiveKeysPresent) return null;

  const { encryptedPayload: _, ...rest } = stored;
  return rest as unknown as T;
}

const PROGRESS_PLAINTEXT = ['id', 'bookId', 'synced'] as const;
export const ANNOTATION_PLAINTEXT = ['id', 'bookId', 'synced'] as const;
export const SYNC_QUEUE_PLAINTEXT = ['id', 'createdAt', 'permanentError'] as const;
const READING_INSIGHT_PLAINTEXT = ['bookId', 'date', 'lastUpdated', 'dirty'] as const;
const PERMISSION_PLAINTEXT = ['bookId'] as const;
const BOOK_FILE_PLAINTEXT = ['bookId', 'cachedAt'] as const;
const CONFLICT_PLAINTEXT = [
  'id',
  'bookId',
  'entityId',
  'type',
  'localTimestamp',
  'remoteTimestamp',
  'createdAt',
  'resolved',
  'resolution',
  'resolvedAt',
] as const;

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export async function getDB(): Promise<IDBPDatabase> {
  if (dbInstance) return dbInstance;
  dbInstance = await openOfflineDb();
  return dbInstance;
}

export async function saveProgress(entry: ProgressEntry): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(entry, PROGRESS_PLAINTEXT);
  assertSessionToken(expectedToken);
  await db.put('progress', stored);
}

export async function getProgress(bookId: string): Promise<ProgressEntry | undefined> {
  const db = await getDB();
  const entries = await db.getAllFromIndex('progress', 'bookId', bookId);
  const decrypted = await Promise.all(
    (entries as Record<string, unknown>[]).map((e) =>
      decryptEntry<ProgressEntry>(e, PROGRESS_PLAINTEXT),
    ),
  );
  const valid = decrypted.filter((e): e is ProgressEntry => e !== null);
  return valid.sort((a, b) => b.lastRead - a.lastRead)[0];
}

export async function getUnsyncedProgress(): Promise<ProgressEntry[]> {
  const db = await getDB();
  const all = await db.getAll('progress');
  const decrypted = await Promise.all(
    (all as Record<string, unknown>[]).map((e) =>
      decryptEntry<ProgressEntry>(e, PROGRESS_PLAINTEXT),
    ),
  );
  return decrypted.filter(
    (entry): entry is ProgressEntry => entry !== null && entry.synced === false,
  );
}

export async function addToSyncQueue(item: SyncQueueItem): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(item, SYNC_QUEUE_PLAINTEXT);
  assertSessionToken(expectedToken);
  await db.put('syncQueue', stored);
}

export async function getSyncQueue(): Promise<SyncQueueItem[]> {
  const db = await getDB();
  const all = await db.getAll('syncQueue');
  const decrypted = await Promise.all(
    (all as Record<string, unknown>[]).map((e) =>
      decryptEntry<SyncQueueItem>(e, SYNC_QUEUE_PLAINTEXT),
    ),
  );
  return decrypted.filter((e): e is SyncQueueItem => e !== null);
}

export async function removeSyncQueueItem(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('syncQueue', id);
}

/** Drop every locally stored reading-activity day and its queued uploads. */
export async function deleteLocalReadingInsights(): Promise<void> {
  const db = await getDB();
  const all = (await db.getAll('syncQueue')) as Record<string, unknown>[];
  const readingInsightIds: string[] = [];
  for (const stored of all) {
    const entry = await decryptEntry<SyncQueueItem>(stored, SYNC_QUEUE_PLAINTEXT);
    if (entry?.type === 'reading-insight' && entry.id) {
      readingInsightIds.push(entry.id);
    }
  }
  const tx = db.transaction(['readingInsights', 'syncQueue'], 'readwrite');
  await tx.objectStore('readingInsights').clear();
  const queue = tx.objectStore('syncQueue');
  for (const id of readingInsightIds) {
    await queue.delete(id);
  }
  await tx.done;
}

export async function updateSyncQueueItem(item: SyncQueueItem): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(item, SYNC_QUEUE_PLAINTEXT);
  assertSessionToken(expectedToken);
  await db.put('syncQueue', stored);
}

export async function cachePermission(permission: PermissionCache): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(permission, PERMISSION_PLAINTEXT);
  assertSessionToken(expectedToken);
  await db.put('permissions', stored);
}

export async function getCachedPermission(bookId: string): Promise<PermissionCache | undefined> {
  const db = await getDB();
  const stored = (await db.get('permissions', bookId)) as Record<string, unknown> | undefined;
  if (!stored) return undefined;
  const entry = await decryptEntry<PermissionCache>(stored, PERMISSION_PLAINTEXT);
  return entry ?? undefined;
}

export async function clearPermissionCache(bookId: string): Promise<void> {
  const db = await getDB();
  await db.delete('permissions', bookId);
}

const GLOSSARY_PLAINTEXT = ['bookId'] as const;

export async function cacheGlossary(cache: GlossaryCache): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(cache, GLOSSARY_PLAINTEXT);
  assertSessionToken(expectedToken);
  await db.put('glossary', stored);
}

export async function getCachedGlossary(bookId: string): Promise<GlossaryCache | undefined> {
  const db = await getDB();
  const stored = (await db.get('glossary', bookId)) as Record<string, unknown> | undefined;
  if (!stored) return undefined;
  const entry = await decryptEntry<GlossaryCache>(stored, GLOSSARY_PLAINTEXT);
  return entry ?? undefined;
}

export async function getAllCachedPermissions(): Promise<PermissionCache[]> {
  const db = await getDB();
  const all = await db.getAll('permissions');
  const results: PermissionCache[] = [];
  for (const stored of all) {
    const entry = await decryptEntry<PermissionCache>(
      stored as Record<string, unknown>,
      PERMISSION_PLAINTEXT,
    );
    if (entry) results.push(entry);
  }
  return results;
}

export async function clearAllPermissionCache(): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('permissions', 'readwrite');
  await tx.store.clear();
  await tx.done;
}

/**
 * Cache the last resolved signed book-file URL for offline reading (A5,
 * GOAP-300). The URL is a time-limited capability, so it is encrypted at rest;
 * the reader falls back to it only when the network is unavailable.
 */
export async function saveBookFile(entry: BookFileEntry): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(entry, BOOK_FILE_PLAINTEXT);
  assertSessionToken(expectedToken);
  await db.put('bookFiles', stored);
}

export async function getBookFile(bookId: string): Promise<BookFileEntry | undefined> {
  const db = await getDB();
  const stored = (await db.get('bookFiles', bookId)) as Record<string, unknown> | undefined;
  if (!stored) return undefined;
  const entry = await decryptEntry<BookFileEntry>(stored, BOOK_FILE_PLAINTEXT);
  return entry ?? undefined;
}

/**
 * Wipe every on-device user-data store tied to the authenticated session.
 * Downloaded book packages are removed separately by
 * `clearEncryptedDataOnAuthLoss` (auth-loss-cleanup.ts) so this hot module
 * never drags the manifest/cache layer into the reader bundle.
 */
export async function clearAllEncryptedData(): Promise<void> {
  const db = await getDB();
  const stores = [...USER_DATA_STORES];
  const tx = db.transaction(stores, 'readwrite');
  await Promise.all(stores.map((name) => tx.objectStore(name).clear()));
  await tx.done;
}

export async function saveReadingInsight(entry: ReadingInsightEntry): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await encryptEntry(entry, READING_INSIGHT_PLAINTEXT);
  assertSessionToken(expectedToken);
  // `dirty` is a plaintext record field so the sync acknowledgement can flip
  // it without a decrypt/re-encrypt round trip (see markReadingInsightSynced).
  await db.put('readingInsights', { ...stored, dirty: true });
}

/**
 * Flip a day's sync marker to clean after its upload was acknowledged, in a
 * single readwrite transaction so a concurrent save either lands entirely
 * before the ack (re-marking the row dirty) or entirely after it — a newer
 * delta can never be lost. An ack is refused when the row changed since the
 * uploaded snapshot (different lastUpdated); it stays dirty and the next sync
 * re-sends it (issue #1604).
 */
export async function markReadingInsightSynced(
  bookId: string,
  date: string,
  expectedLastUpdated: number,
): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('readingInsights', 'readwrite');
  const store = tx.objectStore('readingInsights');
  const stored = (await store.get([bookId, date])) as Record<string, unknown> | undefined;
  if (stored && stored.lastUpdated === expectedLastUpdated) {
    await store.put({ ...stored, dirty: false });
  }
  await tx.done;
}

export async function getReadingInsight(
  bookId: string,
  date: string,
): Promise<ReadingInsightEntry | undefined> {
  const db = await getDB();
  const stored = (await db.get('readingInsights', [bookId, date])) as
    Record<string, unknown> | undefined;
  if (!stored) return undefined;
  const entry = await decryptEntry<ReadingInsightEntry>(stored, READING_INSIGHT_PLAINTEXT);
  return entry ?? undefined;
}

export async function getReadingInsightsForBook(bookId: string): Promise<ReadingInsightEntry[]> {
  const db = await getDB();
  const all = await db.getAllFromIndex('readingInsights', 'bookId', bookId);
  const decrypted = await Promise.all(
    (all as Record<string, unknown>[]).map((e) =>
      decryptEntry<ReadingInsightEntry>(e, READING_INSIGHT_PLAINTEXT),
    ),
  );
  return decrypted.filter((e): e is ReadingInsightEntry => e !== null);
}

/**
 * Persist the full pending-conflicts set. The `conflicts` store mirrors the
 * in-memory Map, so this reconciles (clear + put): resolve/dismiss purges are
 * reflected on disk, keeping the durable surface exactly the set of unresolved
 * conflicts requiring user resolution.
 */
export async function saveConflicts(conflicts: ConflictRecord[]): Promise<void> {
  const expectedToken = captureSessionToken();
  const db = await getDB();
  assertSessionToken(expectedToken);
  const stored = await Promise.all(
    conflicts.map((c) => encryptEntry<ConflictRecord>(c, CONFLICT_PLAINTEXT)),
  );
  assertSessionToken(expectedToken);
  const tx = db.transaction('conflicts', 'readwrite');
  void tx.store.clear();
  for (const row of stored) {
    void tx.store.put(row);
  }
  await tx.done;
}

/** Read every stored conflict, decrypting local/remote versions; drops rows that fail decryption. */
export async function getAllConflicts(): Promise<ConflictRecord[]> {
  const db = await getDB();
  const all = (await db.getAll('conflicts')) as Record<string, unknown>[];
  const decrypted = await Promise.all(
    all.map((e) => decryptEntry<ConflictRecord>(e, CONFLICT_PLAINTEXT)),
  );
  return decrypted.filter((e): e is ConflictRecord => e !== null);
}

/** Wipe the conflicts store (used by purge + tests). */
export async function clearConflictsStore(): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('conflicts', 'readwrite');
  await tx.store.clear();
  await tx.done;
}
