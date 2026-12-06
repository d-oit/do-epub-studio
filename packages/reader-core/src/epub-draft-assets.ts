import {
  MAX_AUTHOR_ASSET_COUNT,
  MAX_AUTHOR_ASSETS_TOTAL_BYTES,
  MAX_AUTHOR_IMAGE_BYTES,
  MAX_AUTHOR_STYLESHEET_BYTES,
} from '@do-epub-studio/shared';
import { normalizeArchivePath, sha256Hex, uniqueName, type OpfData } from './epub-draft-io';

type EligibleMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'text/css';

export interface AssetCandidate {
  id: string;
  archivePath: string;
  name: string;
  mediaType: EligibleMediaType;
  sha256: string;
  bytes: Uint8Array;
  sizeBytes: number;
}

const COVER_PROPERTY = 'cover-image';
const ELIGIBLE_MEDIA_TYPES = new Set<string>(['image/jpeg', 'image/png', 'image/gif', 'text/css']);
const NON_ELIGIBLE_MEDIA_PREFIXES = ['image/', 'font/', 'audio/', 'video/'];

interface CollectedAssets {
  assets: AssetCandidate[];
  assetPathToId: Map<string, string>;
  coverCandidateId: string | null;
  stylesheetAssetIds: string[];
}

export async function collectEpubAssets(
  entries: ReadonlyMap<string, Uint8Array>,
  opf: OpfData,
  opfDir: string,
  addWarning: (message: string) => void,
  safeRef: (value: string) => string,
): Promise<CollectedAssets> {
  const assets: AssetCandidate[] = [];
  const assetPathToId = new Map<string, string>();
  const usedNames = new Map<string, number>();
  let totalAssetBytes = 0;
  let coverCandidateId: string | null = null;
  let coverItemSeen = false;
  const stylesheetAssetIds: string[] = [];

  for (const item of opf.manifest) {
    const isCover = item.properties.includes(COVER_PROPERTY);
    if (isCover) coverItemSeen = true;
    if (!ELIGIBLE_MEDIA_TYPES.has(item.mediaType)) {
      if (NON_ELIGIBLE_MEDIA_PREFIXES.some((prefix) => item.mediaType.startsWith(prefix))) {
        addWarning(
          `Media item "${safeRef(item.href)}" has non-eligible media type "${safeRef(item.mediaType)}" and was skipped`,
        );
      }
      continue;
    }
    const path = normalizeArchivePath(opfDir, item.href);
    if (!path) {
      addWarning(`Media item "${safeRef(item.href)}" has an unsafe archive path and was skipped`);
      continue;
    }
    const entry = entries.get(path);
    if (!entry) {
      addWarning(`Media item "${safeRef(item.href)}" could not be read from the archive`);
      continue;
    }
    if (item.mediaType === 'text/css' && stylesheetAssetIds.length >= 20) {
      addWarning(
        `Media item "${safeRef(item.href)}" exceeds the stylesheet count limit and was skipped`,
      );
      continue;
    }
    const perTypeLimit =
      item.mediaType === 'text/css' ? MAX_AUTHOR_STYLESHEET_BYTES : MAX_AUTHOR_IMAGE_BYTES;
    if (entry.length > perTypeLimit) {
      addWarning(
        `Media item "${safeRef(item.href)}" exceeds its ${String(perTypeLimit)}-byte limit and was skipped`,
      );
      continue;
    }
    if (totalAssetBytes + entry.length > MAX_AUTHOR_ASSETS_TOTAL_BYTES) {
      addWarning(
        `Media item "${safeRef(item.href)}" exceeds the total asset byte budget and was skipped`,
      );
      continue;
    }
    if (assets.length >= MAX_AUTHOR_ASSET_COUNT) {
      addWarning(
        `Media item "${safeRef(item.href)}" exceeds the maximum asset count and was skipped`,
      );
      continue;
    }
    const candidate: AssetCandidate = {
      id: crypto.randomUUID(),
      archivePath: path,
      name: uniqueName(usedNames, path.slice(path.lastIndexOf('/') + 1)),
      mediaType: item.mediaType as EligibleMediaType,
      sha256: await sha256Hex(entry),
      bytes: entry,
      sizeBytes: entry.length,
    };
    assets.push(candidate);
    assetPathToId.set(path, candidate.id);
    totalAssetBytes += entry.length;
    if (isCover) coverCandidateId = candidate.id;
    if (candidate.mediaType === 'text/css') stylesheetAssetIds.push(candidate.id);
  }
  if (coverItemSeen && !coverCandidateId) {
    addWarning('The cover image was not eligible and coverImageAssetId was left unset');
  }

  return { assets, assetPathToId, coverCandidateId, stylesheetAssetIds };
}
