import {
  MAX_AUTHOR_ASSET_COUNT,
  MAX_AUTHOR_ASSETS_TOTAL_BYTES,
  type AuthorPublication,
} from '@do-epub-studio/shared';
import { parseAuthorContent } from '@do-epub-studio/reader-core/author-content';
import { sanitizeAuthorStylesheet } from '@do-epub-studio/reader-core/author-styles';
import { queryFirst } from '../db/client';
import type { Env, JsonRow } from './env';
import { AppError, ConflictError, ValidationError } from './http-errors';

export type AuthorAssetKind = 'image' | 'stylesheet';
export type AuthorAssetMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'text/css';

export interface AuthorAssetRow extends JsonRow {
  id: string;
  book_id: string;
  name: string;
  media_type: AuthorAssetMediaType;
  sha256: string;
  size_bytes: number;
  storage_key: string;
  created_at: string;
}

export function isValidAuthorAssetId(value: string): boolean {
  if (value.length !== 36) return false;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      if (code !== 0x2d) return false;
      continue;
    }
    if (index === 14 && (code < 0x31 || code > 0x38)) return false;
    if (
      index === 19 &&
      code !== 0x38 &&
      code !== 0x39 &&
      code !== 0x61 &&
      code !== 0x62 &&
      code !== 0x41 &&
      code !== 0x42
    ) {
      return false;
    }
    const isDigit = code >= 0x30 && code <= 0x39;
    const isLowerHex = code >= 0x61 && code <= 0x66;
    const isUpperHex = code >= 0x41 && code <= 0x46;
    if (!isDigit && !isLowerHex && !isUpperHex) return false;
  }
  return true;
}

export function publicationAssetRequirements(
  publication: AuthorPublication,
): Map<string, AuthorAssetKind> {
  const requirements = new Map<string, AuthorAssetKind>();
  const requireAsset = (id: string, kind: AuthorAssetKind) => {
    const previousKind = requirements.get(id);
    if (previousKind && previousKind !== kind) {
      throw new ValidationError('An author asset cannot be both an image and a stylesheet');
    }
    requirements.set(id, kind);
  };

  if (publication.coverImageAssetId) requireAsset(publication.coverImageAssetId, 'image');
  for (const id of publication.stylesheetAssetIds) requireAsset(id, 'stylesheet');

  const pending = publication.chapters.flatMap((chapter) =>
    parseAuthorContent(chapter.contentHtml),
  );
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || node.type !== 'element') continue;
    if (node.tag === 'img') {
      const source = node.attributes.find((attribute) => attribute.name === 'src')?.value;
      if (source?.startsWith('asset:')) requireAsset(source.slice('asset:'.length), 'image');
    }
    pending.push(...node.children);
  }

  if (requirements.size > MAX_AUTHOR_ASSET_COUNT) {
    throw new ValidationError(
      `A manuscript may reference at most ${MAX_AUTHOR_ASSET_COUNT} assets`,
    );
  }
  return requirements;
}

function matchesImageSignature(type: AuthorAssetMediaType, bytes: Uint8Array): boolean {
  switch (type) {
    case 'image/jpeg':
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/gif':
      return (
        bytes.length >= 6 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
      );
    default:
      return false;
  }
}

/**
 * Verify bytes against the declared author-asset media type. Images must
 * carry a matching signature; stylesheets must decode as UTF-8 and pass the
 * strict CSS sanitizer. Throws ValidationError on any mismatch.
 */
export function validateAuthorAssetBytes(type: AuthorAssetMediaType, bytes: Uint8Array): void {
  if (type === 'text/css') {
    try {
      const css = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      sanitizeAuthorStylesheet(css);
    } catch (error) {
      throw new ValidationError(
        error instanceof Error ? error.message : 'Stylesheet is invalid or unsafe',
      );
    }
    return;
  }
  if (!matchesImageSignature(type, bytes)) {
    throw new ValidationError('Image bytes do not match the declared media type');
  }
}

/** Stable R2 object key for an author asset (same scheme as the PUT route). */
export function authorAssetStorageKey(bookId: string, assetId: string, sha256: string): string {
  return `books/${bookId}/author-assets/${assetId}/${sha256}`;
}

export interface AuthorAssetInput {
  id: string;
  name: string;
  mediaType: AuthorAssetMediaType;
  bytes: Uint8Array;
  sha256: string;
}

export type StoreAuthorAssetResult = { status: 'created' | 'existing'; row: AuthorAssetRow };

/**
 * Persist one author asset: R2 object + `author_assets` row under the book's
 * count/byte quotas. This is the single asset-creation path shared by the
 * manual upload route and the EPUB import flow.
 *
 * - Returns `created` when a new row was inserted.
 * - Returns `existing` when the same id already holds identical content (a
 *   concurrent requester won the race); the caller reports it as a skip.
 * - Throws ConflictError when the id exists with different content.
 * - Throws a 413 AUTHOR_ASSET_QUOTA AppError when the book quota rejects the
 *   insert; the orphaned R2 object is deleted before returning.
 */
export async function storeAuthorAsset(
  env: Env,
  bookId: string,
  input: AuthorAssetInput,
): Promise<StoreAuthorAssetResult> {
  const storageKey = authorAssetStorageKey(bookId, input.id, input.sha256);
  const createdAt = new Date().toISOString();
  await env.BOOKS_BUCKET.put(storageKey, input.bytes, {
    httpMetadata: { contentType: input.mediaType, cacheControl: 'private, no-store' },
    customMetadata: { bookId, assetId: input.id, sha256: input.sha256 },
  });

  let storedKeyIsReferenced = false;
  try {
    const inserted = await queryFirst<{ id: string }>(
      env,
      `INSERT OR IGNORE INTO author_assets
        (id, book_id, name, media_type, sha256, size_bytes, storage_key, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM author_assets WHERE book_id = ?) < ?
         AND COALESCE((SELECT SUM(size_bytes) FROM author_assets WHERE book_id = ?), 0) + ? <= ?
       RETURNING id`,
      [
        input.id,
        bookId,
        input.name,
        input.mediaType,
        input.sha256,
        input.bytes.byteLength,
        storageKey,
        createdAt,
        bookId,
        MAX_AUTHOR_ASSET_COUNT,
        bookId,
        input.bytes.byteLength,
        MAX_AUTHOR_ASSETS_TOTAL_BYTES,
      ],
    );
    if (inserted) {
      storedKeyIsReferenced = true;
      return {
        status: 'created',
        row: {
          id: input.id,
          book_id: bookId,
          name: input.name,
          media_type: input.mediaType,
          sha256: input.sha256,
          size_bytes: input.bytes.byteLength,
          storage_key: storageKey,
          created_at: createdAt,
        },
      };
    }

    const current = await queryFirst<AuthorAssetRow>(
      env,
      `SELECT id, book_id, name, media_type, sha256, size_bytes, storage_key, created_at
       FROM author_assets WHERE book_id = ? AND id = ?`,
      [bookId, input.id],
    );
    if (current && current.sha256 === input.sha256 && current.media_type === input.mediaType) {
      storedKeyIsReferenced = current.storage_key === storageKey;
      return { status: 'existing', row: current };
    }
    if (current) throw new ConflictError('Asset ID already exists with different content');
    throw new AppError('The book author-asset quota has been reached', 'AUTHOR_ASSET_QUOTA', 413);
  } finally {
    if (!storedKeyIsReferenced) await env.BOOKS_BUCKET.delete(storageKey);
  }
}

/** Delete only assets created by a failed import that no saved draft now references. */
export async function removeUnreferencedAuthorAssets(
  env: Env,
  bookId: string,
  assets: readonly { id: string; storageKey: string }[],
): Promise<void> {
  for (const asset of assets) {
    const deleted = await queryFirst<{ storage_key: string }>(
      env,
      `DELETE FROM author_assets
       WHERE book_id = ? AND id = ? AND storage_key = ?
         AND NOT EXISTS (
           SELECT 1 FROM book_manuscript_drafts
           WHERE book_id = ? AND instr(publication_json, ?) > 0
         )
       RETURNING storage_key`,
      [bookId, asset.id, asset.storageKey, bookId, asset.id],
    );
    if (deleted) await env.BOOKS_BUCKET.delete(deleted.storage_key);
  }
}
