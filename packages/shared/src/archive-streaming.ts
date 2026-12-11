import { UnzipInflate } from 'fflate';
import {
  type IngestLimits,
  type ArchiveRejection,
  ArchiveRejectionError,
  archiveRejection,
  checkXmlDocumentBudget,
  isXmlDocumentName,
} from './ingest-limits';

export interface CdEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  externalAttrs: number;
  versionMadeBy: number;
  isDirectory: boolean;
}

export interface CentralDirectory {
  entries: CdEntry[];
  /** Byte offset just past the central directory (start of EOCD). */
  end: number;
}

const XML_TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });

function mergeChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of chunks) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

export function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] as number) | ((bytes[offset + 1] as number) << 8);
}

export function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] as number) |
    ((bytes[offset + 1] as number) << 8) |
    ((bytes[offset + 2] as number) << 16) |
    ((bytes[offset + 3] as number) << 24)
  );
}

// ---------------------------------------------------------------------------
// Streaming enforcement (measured expanded bytes; never trust headers)
// ---------------------------------------------------------------------------

const LOCAL_HEADER_SIG = 0x04034b50;
const STREAM_CHUNK_SIZE = 64 * 1024;

interface StreamState {
  finished: boolean;
  totalExpanded: number;
  fail: (rejection: ArchiveRejection) => void;
}

/**
 * Decode one entry directly from its local-header slice, measuring *actual*
 * decompressed bytes. Uses a fresh sync `UnzipInflate` per entry (no shared
 * streaming-unzip machinery), which keeps per-archive overhead low while
 * still aborting the moment any budget is crossed.
 */
function streamEntry(
  entry: CdEntry,
  data: Uint8Array,
  dataStart: number,
  dataEnd: number,
  state: StreamState,
  limits: IngestLimits,
  signal: AbortSignal,
): void {
  let entryBytes = 0;
  const isXml = isXmlDocumentName(entry.name);
  const xmlChunks: Uint8Array[] = [];
  let xmlBytes = 0;

  const account = (chunk: Uint8Array, final: boolean): boolean => {
    entryBytes += chunk.byteLength;
    state.totalExpanded += chunk.byteLength;
    if (entryBytes > limits.maxExpandedEntryBytes) {
      state.fail(
        archiveRejection('per-entry-size', {
          entry: entry.name,
          limit: limits.maxExpandedEntryBytes,
          value: entryBytes,
        }),
      );
      return false;
    }
    if (state.totalExpanded > limits.maxExpandedBytes) {
      state.fail(
        archiveRejection('expanded-size', {
          limit: limits.maxExpandedBytes,
          value: state.totalExpanded,
        }),
      );
      return false;
    }
    if (isXml) {
      const chunkBytes = chunk.byteLength;
      if (xmlBytes + chunkBytes > limits.maxXmlDocumentBytes) {
        state.fail(
          archiveRejection('xml-budget', {
            entry: entry.name,
            limit: limits.maxXmlDocumentBytes,
            value: xmlBytes + chunkBytes,
          }),
        );
        return false;
      }
      xmlBytes += chunkBytes;
      xmlChunks.push(chunk);
      if (final) {
        const single = xmlChunks[0];
        const merged = single && xmlChunks.length === 1 ? single : mergeChunks(xmlChunks, xmlBytes);
        const text = XML_TEXT_DECODER.decode(merged);
        const budgetRejection = checkXmlDocumentBudget(text, limits);
        if (budgetRejection) {
          state.fail({ ...budgetRejection, entry: entry.name });
          return false;
        }
      }
    }
    return true;
  };

  if (entry.method === 0) {
    // Stored entry: the compressed bytes ARE the expanded bytes.
    if (!account(data.subarray(dataStart, dataEnd), true)) return;
    return;
  }

  const decoder = new UnzipInflate();
  decoder.ondata = (err, chunk, final) => {
    if (state.finished) return;
    if (err) {
      state.fail(archiveRejection('invalid-archive'));
      return;
    }
    if (!account(chunk, final)) return;
  };
  try {
    for (let offset = dataStart; offset < dataEnd; offset += STREAM_CHUNK_SIZE) {
      if (state.finished || signal.aborted) break;
      const end = offset + STREAM_CHUNK_SIZE >= dataEnd;
      decoder.push(data.subarray(offset, Math.min(offset + STREAM_CHUNK_SIZE, dataEnd)), end);
    }
  } catch {
    state.fail(archiveRejection('invalid-archive'));
  }
}

export function runStreamingValidation(
  data: Uint8Array,
  cd: CentralDirectory,
  limits: IngestLimits,
  signal: AbortSignal,
): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const state: StreamState = {
    finished: false,
    totalExpanded: 0,
    fail: (rejection) => {
      if (state.finished) return;
      state.finished = true;
      reject(new ArchiveRejectionError(rejection));
    },
  };

  let localOffset = 0;
  try {
    for (let index = 0; index < cd.entries.length; index += 1) {
      const entry = cd.entries[index];
      if (!entry) {
        state.fail(archiveRejection('invalid-archive'));
        break;
      }
      if (state.finished) break;
      if (signal.aborted) {
        state.fail(archiveRejection('timeout'));
        break;
      }
      if (localOffset + 30 > cd.end || readU32(data, localOffset) !== LOCAL_HEADER_SIG) {
        state.fail(archiveRejection('invalid-archive'));
        break;
      }
      const localNameLen = readU16(data, localOffset + 26);
      const localExtraLen = readU16(data, localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      if (entry.isDirectory) {
        localOffset = dataStart;
        continue;
      }
      const dataEnd = dataStart + entry.compressedSize;
      if (dataEnd > cd.end) {
        state.fail(archiveRejection('invalid-archive'));
        break;
      }
      streamEntry(entry, data, dataStart, dataEnd, state, limits, signal);
      if (index === cd.entries.length - 1) break;
      // Streaming ZIP writers append a data-descriptor after the compressed
      // bytes (local header sizes are zero). Scan forward to the next local
      // header signature instead of assuming a fixed offset.
      let next = dataEnd;
      while (next < cd.end - 4 && readU32(data, next) !== LOCAL_HEADER_SIG) {
        next += 1;
      }
      if (readU32(data, next) !== LOCAL_HEADER_SIG) {
        state.fail(archiveRejection('invalid-archive'));
        break;
      }
      localOffset = next;
    }
    if (!state.finished) resolve();
  } catch {
    state.fail(archiveRejection('invalid-archive'));
  }
  return promise;
}
