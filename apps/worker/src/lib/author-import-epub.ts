import type { AuthorPublication } from '@do-epub-studio/shared';
import type { EpubToDraftResult } from '../../../../packages/reader-core/src/epub-to-draft';
import { queryFirst } from '../db/client';
import type { Env } from './env';
import { AppError, ValidationError } from './http-errors';
import { storeAuthorAsset, validateAuthorAssetBytes } from './author-publication-assets';

/**
 * Load the book's current published EPUB revision (the newest `book_files`
 * row, same selection as the reader catalog) and return its raw bytes. A
 * missing revision row or a missing R2 object both yield null — both are the
 * "no published EPUB" state.
 */
export async function loadCurrentPublishedEpub(
  env: Env,
  bookId: string,
): Promise<Uint8Array | null> {
  const file = await queryFirst<{ id: string; storage_key: string }>(
    env,
    'SELECT id, storage_key FROM book_files WHERE book_id = ? ORDER BY created_at DESC LIMIT 1',
    [bookId],
  );
  if (!file) return null;
  const object = await env.BOOKS_BUCKET.get(file.storage_key);
  if (!object) return null;
  return new Uint8Array(await object.arrayBuffer());
}

const SRC_REF_RE = /((?:<img\b|<source\b)[^>]*?\bsrc=")([^"]*)(")/g;

/**
 * Rewrite media references in imported chapter content to the author-asset
 * scheme (`asset:<uuid>`, the same scheme publicationAssetRequirements parses).
 * Matched by the unique media basename assigned during conversion; refs that
 * do not resolve to an imported asset are left untouched.
 */
export function rewriteImportedAssetRefs(
  contentHtml: string,
  assetNameToId: ReadonlyMap<string, string>,
): string {
  if (assetNameToId.size === 0 || !contentHtml.includes('src=')) return contentHtml;
  return contentHtml.replace(SRC_REF_RE, (match, prefix: string, ref: string, suffix: string) => {
    const basename = ref.split(/[?#]/)[0]?.split('/').pop() ?? '';
    const assetId = basename ? assetNameToId.get(basename) : undefined;
    if (!assetId) return match;
    return `${prefix}asset:${assetId}${suffix}`;
  });
}

export interface ImportAssetsResult {
  publication: AuthorPublication;
  assetsCreated: number;
  assetsSkipped: number;
  warnings: string[];
}

/**
 * Persist the converted EPUB's eligible media as author assets and rewire the
 * draft to reference them. Assets identical (by SHA-256) to one the book
 * already owns are skipped and reused; assets the book quota rejects (or
 * whose bytes do not match their declared media type) are skipped with a
 * warning and left unreferenced.
 */
export async function importAssetsFromDraft(
  env: Env,
  bookId: string,
  conversion: EpubToDraftResult,
): Promise<ImportAssetsResult> {
  const warnings = [...conversion.warnings];
  let assetsCreated = 0;
  let assetsSkipped = 0;
  // Candidate id (as emitted by the converter) -> final stored asset id.
  const idMap = new Map<string, string>();
  // Media basename -> final stored asset id, for content ref rewriting.
  const nameToId = new Map<string, string>();

  for (const candidate of conversion.assets) {
    const existing = await queryFirst<{ id: string }>(
      env,
      'SELECT id FROM author_assets WHERE book_id = ? AND sha256 = ? LIMIT 1',
      [bookId, candidate.sha256],
    );
    if (existing) {
      idMap.set(candidate.id, existing.id);
      nameToId.set(candidate.name, existing.id);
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
      nameToId.set(candidate.name, stored.row.id);
      if (stored.status === 'created') assetsCreated += 1;
      else assetsSkipped += 1;
    } catch (error) {
      const skipable = error instanceof AppError && error.code === 'AUTHOR_ASSET_QUOTA';
      if (!skipable && !(error instanceof ValidationError)) throw error;
      assetsSkipped += 1;
      warnings.push(
        `Asset "${candidate.name}" could not be imported (${error instanceof Error ? error.message : 'invalid media bytes'})`,
      );
    }
  }

  const publication = rewritePublicationAssetIds(conversion.publication, idMap, nameToId);
  return { publication, assetsCreated, assetsSkipped, warnings };
}

function rewritePublicationAssetIds(
  publication: AuthorPublication,
  idMap: ReadonlyMap<string, string>,
  nameToId: ReadonlyMap<string, string>,
): AuthorPublication {
  return {
    ...publication,
    coverImageAssetId: publication.coverImageAssetId
      ? (idMap.get(publication.coverImageAssetId) ?? publication.coverImageAssetId)
      : null,
    stylesheetAssetIds: publication.stylesheetAssetIds.map((id) => idMap.get(id) ?? id),
    chapters: publication.chapters.map((chapter) => ({
      ...chapter,
      contentHtml: rewriteImportedAssetRefs(chapter.contentHtml, nameToId),
    })),
  };
}
