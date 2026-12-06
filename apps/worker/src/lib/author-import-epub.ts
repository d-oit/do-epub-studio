import type { AuthorPublication } from '@do-epub-studio/shared';
import {
  EPUB_DRAFT_IMPORT_LIMITS,
  remapImportedAssetReferences,
  type EpubToDraftResult,
} from '@do-epub-studio/reader-core/epub-draft';
import { queryFirst } from '../db/client';
import type { Env } from './env';
import { AppError, ValidationError } from './http-errors';
import {
  removeUnreferencedAuthorAssets,
  storeAuthorAsset,
  validateAuthorAssetBytes,
} from './author-publication-assets';

export interface LoadedPublishedEpub {
  revisionId: string;
  bytes: Uint8Array;
}

/**
 * Load the book's newest immutable EPUB and return its revision identity with
 * the raw bytes so associated revision metadata cannot drift to another file.
 */
export async function loadCurrentPublishedEpub(
  env: Env,
  bookId: string,
): Promise<LoadedPublishedEpub | null> {
  const file = await queryFirst<{ id: string; storage_key: string }>(
    env,
    'SELECT id, storage_key FROM book_files WHERE book_id = ? ORDER BY created_at DESC LIMIT 1',
    [bookId],
  );
  if (!file) return null;
  const object = await env.BOOKS_BUCKET.get(file.storage_key);
  if (!object) return null;
  if (object.size > EPUB_DRAFT_IMPORT_LIMITS.maxCompressedBytes) {
    throw new AppError(
      'Published EPUB exceeds the author import compressed-size limit',
      'ARCHIVE_COMPRESSED_SIZE',
      413,
    );
  }
  return {
    revisionId: file.id,
    bytes: new Uint8Array(await object.arrayBuffer()),
  };
}

export interface ImportAssetsResult {
  publication: AuthorPublication;
  assetsCreated: number;
  assetsSkipped: number;
  createdAssets: { id: string; storageKey: string }[];
  warnings: string[];
}

/**
 * Persist the converted EPUB's eligible media as author assets and rewire the
 * draft to reference them. Assets identical (by SHA-256 and media type) to
 * one the book already owns are reused; over-quota assets are omitted from
 * every reference in the draft.
 */
export async function importAssetsFromDraft(
  env: Env,
  bookId: string,
  conversion: EpubToDraftResult,
): Promise<ImportAssetsResult> {
  const warnings = [...conversion.warnings];
  let assetsCreated = 0;
  let assetsSkipped = 0;
  const idMap = new Map<string, string>();
  const createdAssets: ImportAssetsResult['createdAssets'] = [];

  try {
    for (const candidate of conversion.assets) {
      const existing = await queryFirst<{ id: string }>(
        env,
        'SELECT id FROM author_assets WHERE book_id = ? AND sha256 = ? AND media_type = ? LIMIT 1',
        [bookId, candidate.sha256, candidate.mediaType],
      );
      if (existing) {
        idMap.set(candidate.id, existing.id);
        assetsSkipped += 1;
        continue;
      }

      try {
        validateAuthorAssetBytes(candidate.mediaType, candidate.bytes);
        const stored = await storeAuthorAsset(env, bookId, {
          id: candidate.id,
          name: candidate.name,
          mediaType: candidate.mediaType,
          bytes: candidate.bytes,
          sha256: candidate.sha256,
        });
        idMap.set(candidate.id, stored.row.id);
        if (stored.status === 'created') {
          assetsCreated += 1;
          createdAssets.push({ id: stored.row.id, storageKey: stored.row.storage_key });
        } else {
          assetsSkipped += 1;
        }
      } catch (error) {
        const skipable = error instanceof AppError && error.code === 'AUTHOR_ASSET_QUOTA';
        if (!skipable && !(error instanceof ValidationError)) throw error;
        assetsSkipped += 1;
        warnings.push(
          `Asset "${candidate.name}" could not be imported (${error instanceof Error ? error.message : 'invalid media bytes'})`,
        );
      }
    }

    return {
      publication: rewritePublicationAssetIds(conversion.publication, idMap),
      assetsCreated,
      assetsSkipped,
      createdAssets,
      warnings,
    };
  } catch (error) {
    await removeUnreferencedAuthorAssets(env, bookId, createdAssets);
    throw error;
  }
}

function rewritePublicationAssetIds(
  publication: AuthorPublication,
  idMap: ReadonlyMap<string, string>,
): AuthorPublication {
  return {
    ...publication,
    coverImageAssetId: publication.coverImageAssetId
      ? (idMap.get(publication.coverImageAssetId) ?? null)
      : null,
    stylesheetAssetIds: [
      ...new Set(
        publication.stylesheetAssetIds
          .map((id) => idMap.get(id))
          .filter((id): id is string => id !== undefined),
      ),
    ],
    chapters: publication.chapters.map((chapter) => ({
      ...chapter,
      contentHtml: remapImportedAssetReferences(chapter.contentHtml, idMap),
    })),
  };
}
