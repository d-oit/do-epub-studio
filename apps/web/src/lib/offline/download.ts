import { beginDownload, commitDownload, failDownload } from './manifest-store';
import {
  deleteDownloadCaches,
  getCacheStorage,
  isQuotaError,
  type CacheStorageLike,
} from './cache';
import { sha256Hex } from './integrity';
import { prepareSpaceFor } from './eviction';
import type { DownloadManifest, DownloadResourceSpec } from './manifest-types';

/**
 * Offline download engine (issue #1485).
 *
 * Each attempt writes to an isolated cache namespace, verifies the stored
 * response, then publishes that namespace with one IndexedDB CAS. A partial,
 * failed, or superseded attempt is never served as a complete book.
 */

export type OfflineDownloadErrorCode =
  'quota' | 'integrity' | 'network' | 'race' | 'canceled' | 'unauthorized';

export class OfflineDownloadError extends Error {
  readonly code: OfflineDownloadErrorCode;

  constructor(code: OfflineDownloadErrorCode, message: string) {
    super(message);
    this.name = 'OfflineDownloadError';
    this.code = code;
  }
}

export interface ResolvedFileUrl {
  url: string;
  fileId?: string;
  fileSize?: number;
}

export interface DownloadOptions {
  bookId: string;
  /** Server file id (package version) — resolved lazily when not provided. */
  packageVersion?: string;
  resolveFileUrl: () => Promise<ResolvedFileUrl>;
  fetchImpl?: typeof fetch;
  cacheStorage?: CacheStorageLike;
  signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
}

function errorCodeOf(err: unknown): OfflineDownloadErrorCode {
  if (err instanceof OfflineDownloadError) return err.code;
  if (isQuotaError(err)) return 'quota';
  if (err && typeof err === 'object' && 'status' in err && typeof err.status === 'number') {
    if (err.status === 401 || err.status === 403) return 'unauthorized';
  }
  if (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError') {
    return 'canceled';
  }
  return 'network';
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface DownloadAttempt {
  attemptId: string;
  cacheName: string;
  previous: DownloadManifest | undefined;
}

interface DownloadedEpub {
  url: string;
  contentType: string;
  expectedBytes: number;
  buffer: ArrayBuffer;
  bytes: number;
  sha256: string;
}

interface AttemptContext {
  bookId: string;
  attemptId: string;
  cacheName: string;
  cacheStorage: CacheStorageLike;
}

async function resolveFileUrl(options: DownloadOptions): Promise<ResolvedFileUrl> {
  try {
    const resolved = await options.resolveFileUrl();
    options.signal?.throwIfAborted();
    return resolved;
  } catch (err) {
    throw new OfflineDownloadError(errorCodeOf(err), errorMessageOf(err));
  }
}

async function beginAttempt(
  options: DownloadOptions,
  resolved: ResolvedFileUrl,
): Promise<DownloadAttempt> {
  try {
    return await beginDownload(
      options.bookId,
      options.packageVersion ?? resolved.fileId ?? options.bookId,
      resolved.fileSize ?? 0,
      options.signal,
    );
  } catch (err) {
    const code = errorCodeOf(err);
    throw new OfflineDownloadError(
      code === 'network' ? 'quota' : code,
      `Could not open a download attempt: ${errorMessageOf(err)}`,
    );
  }
}

async function removePreviousCaches(
  cacheStorage: CacheStorageLike,
  previous: DownloadManifest | undefined,
): Promise<void> {
  if (!previous) return;
  try {
    await deleteDownloadCaches(cacheStorage, previous);
  } catch {
    // Best-effort; recovery removes leftovers later.
  }
}

async function fetchEpub(
  options: DownloadOptions,
  resolved: ResolvedFileUrl,
): Promise<DownloadedEpub> {
  const response = await (options.fetchImpl ?? fetch)(resolved.url, {
    signal: options.signal,
  });
  if (response.status !== 200) {
    throw new OfflineDownloadError('network', `Download failed with status ${response.status}`);
  }

  const buffer = await response.arrayBuffer();
  const bytes = buffer.byteLength;
  const expectedBytes = resolved.fileSize ?? 0;
  if (bytes === 0) {
    throw new OfflineDownloadError('integrity', 'Empty EPUB download');
  }
  if (expectedBytes > 0 && expectedBytes !== bytes) {
    throw new OfflineDownloadError(
      'integrity',
      `Size mismatch: server reported ${expectedBytes} bytes, got ${bytes}`,
    );
  }

  return {
    url: resolved.url,
    contentType: response.headers.get('content-type') ?? 'application/octet-stream',
    expectedBytes,
    buffer,
    bytes,
    sha256: await sha256Hex(buffer),
  };
}

async function storeVerifiedResource(
  options: DownloadOptions,
  cacheStorage: CacheStorageLike,
  cacheName: string,
  epub: DownloadedEpub,
): Promise<DownloadResourceSpec> {
  await prepareSpaceFor(epub.bytes, { cacheStorage });
  options.signal?.throwIfAborted();

  const attemptCache = await cacheStorage.open(cacheName);
  await attemptCache.put(
    epub.url,
    new Response(epub.buffer, {
      status: 200,
      headers: {
        'Content-Type': epub.contentType,
        'Content-Length': String(epub.bytes),
      },
    }),
  );
  options.signal?.throwIfAborted();

  const stored = await attemptCache.match(epub.url);
  if (!stored) {
    throw new OfflineDownloadError('integrity', 'Stored resource missing after write');
  }
  const storedBuffer = await stored.arrayBuffer();
  const storedHash = await sha256Hex(storedBuffer);
  if (storedBuffer.byteLength !== epub.bytes || storedHash !== epub.sha256) {
    throw new OfflineDownloadError('integrity', 'Stored resource failed integrity check');
  }

  options.onProgress?.(epub.bytes, epub.expectedBytes || epub.bytes);
  return { url: epub.url, bytes: epub.bytes, sha256: epub.sha256 };
}

async function publishAttempt(
  options: DownloadOptions,
  attemptId: string,
  resource: DownloadResourceSpec,
  totalBytes: number,
): Promise<DownloadManifest> {
  const committed = await commitDownload(
    options.bookId,
    attemptId,
    [resource],
    totalBytes,
    options.signal,
  );
  if (!committed) {
    throw new OfflineDownloadError('race', 'Download superseded by a newer attempt');
  }
  return committed;
}

async function rollbackAttempt(context: AttemptContext, err: unknown): Promise<never> {
  try {
    await deleteDownloadCaches(context.cacheStorage, {
      cacheName: context.cacheName,
      stagingCacheName: null,
    });
  } catch {
    // Best-effort; recovery removes leftovers later.
  }

  const code = errorCodeOf(err);
  try {
    await failDownload(context.bookId, context.attemptId, code, errorMessageOf(err));
  } catch {
    // Superseded or DB error; nothing else to do.
  }
  if (err instanceof OfflineDownloadError) throw err;
  throw new OfflineDownloadError(code, errorMessageOf(err));
}

export async function downloadBookForOffline(options: DownloadOptions): Promise<DownloadManifest> {
  const cacheStorage = options.cacheStorage ?? getCacheStorage();
  if (!cacheStorage) {
    throw new OfflineDownloadError('network', 'CacheStorage is unavailable in this browser');
  }

  const resolved = await resolveFileUrl(options);
  const attempt = await beginAttempt(options, resolved);
  await removePreviousCaches(cacheStorage, attempt.previous);
  const context: AttemptContext = {
    bookId: options.bookId,
    attemptId: attempt.attemptId,
    cacheName: attempt.cacheName,
    cacheStorage,
  };

  try {
    const epub = await fetchEpub(options, resolved);
    const resource = await storeVerifiedResource(options, cacheStorage, attempt.cacheName, epub);
    return await publishAttempt(options, attempt.attemptId, resource, epub.bytes);
  } catch (err) {
    return rollbackAttempt(context, err);
  }
}
