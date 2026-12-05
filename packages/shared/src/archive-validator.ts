import { withTimeout } from './timeout';
import { createTraceId } from './telemetry';
import {
  ArchiveRejectionError,
  archiveRejection,
  archiveRejectionFromError,
  resolveIngestLimits,
  type IngestLimits,
} from './ingest-limits';
import { parseCentralDirectory } from './zip-central-directory';
import { preflightCentralDirectory } from './archive-preflight';
import { runStreamingValidation } from './archive-streaming';

/**
 * One end-to-end resource budget for untrusted EPUB/ZIP ingestion, enforced
 * consistently at upload, validation, and reader import. See
 * `packages/shared/src/ingest-limits.ts` for the documented policy; this
 * module implements it in two phases:
 *
 * 1. Central-directory preflight (`zip-central-directory.ts` +
 *    `archive-preflight.ts`) — parse the ZIP central directory and reject
 *    before any decompression: malformed/truncated archives, path traversal,
 *    absolute paths, duplicate normalized paths (Unicode NFC/NFD
 *    collisions), symlink/unsupported entry types, encrypted entries, entry
 *    count, compressed size, and suspicious header-declared compression
 *    ratios.
 * 2. Streaming enforcement (`archive-streaming.ts`) — decompress with
 *    fflate while measuring *actual* expanded bytes per entry and
 *    cumulatively (header sizes are never trusted), bounding XML/SMIL
 *    document bytes by encoded bytes plus nesting depth/element count, and
 *    aborting on the wall-clock budget.
 */

export interface ArchiveValidationOptions {
  /** Wall-clock budget in ms (defaults to `limits.maxParseDurationMs`). */
  timeoutMs?: number;
  traceId?: string;
  /** Overrides on top of {@link DEFAULT_INGEST_LIMITS}. */
  limits?: Partial<IngestLimits>;
}

export { ArchiveRejectionError, DEFAULT_INGEST_LIMITS } from './ingest-limits';
// ---------------------------------------------------------------------------

/**
 * Validate an untrusted EPUB/ZIP archive against the documented ingest
 * limits. Resolves when safe; rejects with {@link ArchiveRejectionError}
 * (stable code, user-readable message) otherwise.
 */
export async function validateArchive(
  data: Uint8Array,
  options?: ArchiveValidationOptions,
): Promise<void> {
  const limits = resolveIngestLimits(options?.limits);
  const traceId = options?.traceId ?? createTraceId();
  try {
    await withTimeout((signal) => validateArchiveInner(data, limits, signal), {
      timeoutMs: options?.timeoutMs ?? limits.maxParseDurationMs,
      operation: 'archive-ingest',
      traceId,
    });
  } catch (error) {
    if (error instanceof ArchiveRejectionError) throw error;
    throw archiveRejectionFromError(error);
  }
}

async function validateArchiveInner(
  data: Uint8Array,
  limits: IngestLimits,
  signal: AbortSignal,
): Promise<void> {
  if (data.byteLength > limits.maxCompressedBytes) {
    throw new ArchiveRejectionError(
      archiveRejection('compressed-size', {
        limit: limits.maxCompressedBytes,
        value: data.byteLength,
      }),
    );
  }
  const cdOrRejection = parseCentralDirectory(data);
  if ('entries' in cdOrRejection) {
    const preflight = preflightCentralDirectory(cdOrRejection, limits);
    if (preflight) throw new ArchiveRejectionError(preflight);
    await runStreamingValidation(data, cdOrRejection, limits, signal);
  } else {
    throw new ArchiveRejectionError(cdOrRejection);
  }
}
