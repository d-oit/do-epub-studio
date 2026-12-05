/**
 * ZIP central-directory parsing for untrusted EPUB/ZIP ingestion.
 *
 * This module implements phase 1 of the ingest validator: locate the
 * End-of-Central-Directory record and parse the central directory WITHOUT
 * decompressing anything. Returns a typed rejection when the directory is
 * malformed, truncated, or uses unsupported (ZIP64) structures. See
 * `archive-validator.ts` for the end-to-end budget policy.
 */
import { type ArchiveRejection, archiveRejection } from './ingest-limits';

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const MAX_EOCD_SCAN_BYTES = 65_557; // 65535-byte comment + 22-byte EOCD
const MAX_PATH_BYTES = 4096;
const ZIP64_SENTINEL = 0xffff;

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

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const LATIN1_DECODER = new TextDecoder('latin1', { fatal: false });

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

function invalid(): ArchiveRejection {
  return archiveRejection('invalid-archive');
}

/**
 * Locate the End-of-Central-Directory record by scanning the last 64 KiB+22
 * bytes for the signature. Returns -1 when absent.
 */
function findEocd(data: Uint8Array): number {
  const start = Math.max(0, data.byteLength - MAX_EOCD_SCAN_BYTES);
  for (let i = data.byteLength - 22; i >= start; i -= 1) {
    if (readU32(data, i) === EOCD_SIG) return i;
  }
  return -1;
}

/**
 * Parse the central directory WITHOUT decompressing anything. Returns a typed
 * rejection when the directory is malformed, truncated, or uses unsupported
 * (ZIP64) structures.
 */
export function parseCentralDirectory(data: Uint8Array): CentralDirectory | ArchiveRejection {
  if (data.byteLength < 22) return invalid();
  const eocdOffset = findEocd(data);
  if (eocdOffset === -1) return invalid();

  if (readU16(data, eocdOffset + 4) !== 0 || readU16(data, eocdOffset + 6) !== 0) {
    return invalid(); // multi-disk archives unsupported
  }
  const declaredCount = readU16(data, eocdOffset + 10);
  const cdSize = readU32(data, eocdOffset + 12);
  const cdOffset = readU32(data, eocdOffset + 16);
  if (declaredCount === ZIP64_SENTINEL || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return invalid(); // ZIP64 uses 64-bit fields we deliberately do not parse
  }
  if (cdOffset + cdSize > data.byteLength) return invalid(); // truncated CD

  const entries: CdEntry[] = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (pos < cdEnd) {
    if (pos + 46 > cdEnd || readU32(data, pos) !== CDH_SIG) return invalid();
    const versionMadeBy = readU16(data, pos + 4);
    const flags = readU16(data, pos + 8);
    const method = readU16(data, pos + 10);
    const compressedSize = readU32(data, pos + 20);
    const uncompressedSize = readU32(data, pos + 24);
    const nameLen = readU16(data, pos + 28);
    const extraLen = readU16(data, pos + 30);
    const commentLen = readU16(data, pos + 32);
    const externalAttrs = readU32(data, pos + 38);
    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdEnd) return invalid();
    if (nameLen > MAX_PATH_BYTES) {
      return archiveRejection('unsafe-path');
    }
    const rawName = data.subarray(pos + 46, pos + 46 + nameLen);
    const name =
      (flags & 0x800) !== 0 ? UTF8_DECODER.decode(rawName) : LATIN1_DECODER.decode(rawName);
    entries.push({
      name,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      externalAttrs,
      versionMadeBy,
      isDirectory: name.endsWith('/'),
    });
    pos = headerEnd;
  }
  if (entries.length !== declaredCount) return invalid();
  return { entries, end: cdOffset + cdSize };
}
