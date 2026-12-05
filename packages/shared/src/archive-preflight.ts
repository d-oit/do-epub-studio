/**
 * Central-directory preflight checks for untrusted EPUB/ZIP ingestion.
 *
 * Runs before any decompression: rejects path traversal, absolute paths,
 * duplicate normalized paths (Unicode NFC/NFD collisions),
 * symlink/unsupported entry types, encrypted entries, entry count, and
 * suspicious header-declared compression ratios. See `archive-validator.ts`
 * for the end-to-end budget policy.
 */
import { type ArchiveRejection, archiveRejection, type IngestLimits } from './ingest-limits';
import { type CdEntry, type CentralDirectory } from './zip-central-directory';

const DRIVE_LETTER = /^[a-zA-Z]:/;

/** Returns a rejection for unsafe or unsupported paths, or null when safe. */
function checkPathSafety(entry: CdEntry): ArchiveRejection | null {
  const { name } = entry;
  if (name.length === 0 || name.includes('\0') || name.includes('\\')) {
    return archiveRejection('unsafe-path', { entry: name });
  }
  if (name.startsWith('/') || name.startsWith('//') || DRIVE_LETTER.test(name)) {
    return archiveRejection('unsafe-path', { entry: name });
  }
  const trimmed = entry.isDirectory ? name.slice(0, -1) : name;
  if (trimmed.length === 0) return archiveRejection('unsafe-path', { entry: name });
  const segments = trimmed.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i] as string;
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return archiveRejection('unsafe-path', { entry: name });
    }
  }
  return null;
}

function checkEntryType(entry: CdEntry): ArchiveRejection | null {
  if ((entry.flags & 0x1) !== 0) {
    return archiveRejection('encrypted-entry', { entry: entry.name });
  }
  if (entry.method !== 0 && entry.method !== 8) {
    return archiveRejection('unsupported-entry', { entry: entry.name });
  }
  const madeByUnix = entry.versionMadeBy >>> 8 === 3;
  if (madeByUnix) {
    const mode = entry.externalAttrs >>> 16;
    const type = mode & 0xf000;
    if (type === 0xa000) return archiveRejection('symlink-entry', { entry: entry.name });
    if (type !== 0x8000 && type !== 0x4000 && type !== 0) {
      return archiveRejection('unsupported-entry', { entry: entry.name });
    }
  }
  return null;
}

function checkRatioPreflight(entry: CdEntry, maxRatio: number): ArchiveRejection | null {
  if (entry.method === 0) return null; // stored entries expand ~1:1
  if (entry.compressedSize === 0 && entry.uncompressedSize > 0) {
    return archiveRejection('ratio', { entry: entry.name });
  }
  if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > maxRatio) {
    return archiveRejection('ratio', {
      entry: entry.name,
      limit: maxRatio,
      value: entry.uncompressedSize / entry.compressedSize,
    });
  }
  return null;
}

/**
 * Run all central-directory preflight checks. Returns null when the archive
 * passes, otherwise the first rejection (deterministic order).
 */
export function preflightCentralDirectory(
  cd: CentralDirectory,
  limits: IngestLimits,
): ArchiveRejection | null {
  if (cd.entries.length > limits.maxEntryCount) {
    return archiveRejection('entry-count', {
      limit: limits.maxEntryCount,
      value: cd.entries.length,
    });
  }
  const seenCanonical = new Map<string, string>();
  for (const entry of cd.entries) {
    const unsafe = checkPathSafety(entry);
    if (unsafe) return unsafe;
    const type = checkEntryType(entry);
    if (type) return type;
    const ratio = checkRatioPreflight(entry, limits.maxCompressionRatio);
    if (ratio) return ratio;
    const canonical = (entry.isDirectory ? entry.name.slice(0, -1) : entry.name).normalize('NFC');
    if (seenCanonical.has(canonical)) {
      return archiveRejection('duplicate-path', { entry: entry.name });
    }
    seenCanonical.set(canonical, entry.name);
  }
  return null;
}
