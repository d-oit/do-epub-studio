import type { Context } from 'hono';
import {
  AuthorPublicationSchema,
  PublishManuscriptBodySchema,
  type AuthorPublication,
  type PublishManuscriptBody,
} from '@do-epub-studio/shared';
export { PublishManuscriptBodySchema };
import { packageEpub3 } from '@do-epub-studio/reader-core/packager';
import { exportAnnotationsToEpub } from '@do-epub-studio/reader-core/packager';
import type { EpubExportAnnotation } from '@do-epub-studio/reader-core/packager';
import { validateArchive } from '@do-epub-studio/shared/src/archive-validator';
import {
  ArchiveRejectionError,
  archiveRejectionStatusCode,
} from '@do-epub-studio/shared/src/ingest-limits';
import type { Env, JsonRow } from '../lib/env';
import { execute, queryAll, queryFirst } from '../db/client';
import { ConflictError, NotFoundError, ValidationError, AppError } from '../lib/http-errors';
import { logAudit } from '../audit';
import { bumpCacheVersion } from '../lib/edge-cache';
import { finalizeBookEpubRevision } from '../lib/epub-revisions';
import { publicationAssetRequirements } from '../lib/author-publication-assets';

type AuthorContext = Context<{
  Bindings: Env;
  Variables: { authorUser: { email: string; id: string; role: string } };
}>;

interface AssetRow extends JsonRow {
  id: string;
  media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'text/css';
  sha256: string;
  size_bytes: number;
  storage_key: string;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function deterministicRevisionId(bookId: string, sha256: string): Promise<string> {
  const input = new TextEncoder().encode(`do-epub-author-revision:${bookId}:${sha256}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  const bytes = digest.slice(0, 16);
  const versionByte = bytes[6] as number;
  const variantByte = bytes[8] as number;
  bytes[6] = (versionByte & 0x0f) | 0x50;
  bytes[8] = (variantByte & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function normalizeDraftTimestamp(value: string): string {
  if (value.length === 19 && value[10] === ' ') {
    return `${value.slice(0, 10)}T${value.slice(11)}Z`;
  }
  return value;
}

async function loadPackagedAssets(
  env: Env,
  bookId: string,
  publication: AuthorPublication,
): Promise<{ id: string; data: Uint8Array; mediaType: AssetRow['media_type'] }[]> {
  const requirements = publicationAssetRequirements(publication);
  if (requirements.size === 0) return [];

  const ids = [...requirements.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const rows = await queryAll<AssetRow>(
    env,
    `SELECT id, media_type, sha256, size_bytes, storage_key
     FROM author_assets WHERE book_id = ? AND id IN (${placeholders})`,
    [bookId, ...ids],
  );
  const assetsById = new Map(rows.map((row) => [row.id, row]));
  if (assetsById.size !== requirements.size) {
    throw new ValidationError('A referenced author asset is missing');
  }

  const packaged = await Promise.all(
    [...requirements].map(async ([id, kind]) => {
      const row = assetsById.get(id);
      if (!row) throw new ValidationError('A referenced author asset is missing');
      const isImage =
        row.media_type === 'image/jpeg' ||
        row.media_type === 'image/png' ||
        row.media_type === 'image/gif';
      if (
        (kind === 'image' && !isImage) ||
        (kind === 'stylesheet' && row.media_type !== 'text/css')
      ) {
        throw new ValidationError('A referenced author asset has the wrong media type');
      }
      const object = await env.BOOKS_BUCKET.get(row.storage_key);
      if (!object) throw new NotFoundError('Author asset');
      const data = new Uint8Array(await object.arrayBuffer());
      if (data.byteLength !== row.size_bytes || (await sha256Hex(data)) !== row.sha256) {
        throw new ConflictError('Stored author asset failed its integrity check');
      }
      return { id, data, mediaType: row.media_type };
    }),
  );
  return packaged;
}

interface FeedbackRow extends JsonRow {
  id: string;
  book_id: string;
  chapter_ref: string | null;
  cfi: string | null;
  selected_text: string | null;
  prefix: string | null;
  suffix: string | null;
  kind: 'comment' | 'suggestion';
  body: string;
  status: string;
  visibility: string;
}

/**
 * Look up selected accepted editorial feedback and convert to Web Annotation
 * format for EPUB export (#1703). Only feedback that is:
 * - In the requested ID list
 * - Belongs to this book (cross-book/cross-tenant prevented)
 * - Has status 'accepted' (only accepted feedback is eligible)
 * - Has visibility 'private' (the only allowed visibility for this channel)
 * is included. Export-time checks prevent revoked/stale selections.
 */
async function loadSelectedFeedbackAnnotations(
  env: Env,
  bookId: string,
  feedbackIds: readonly string[],
): Promise<EpubExportAnnotation[]> {
  if (feedbackIds.length === 0) return [];

  const placeholders = feedbackIds.map(() => '?').join(', ');
  const rows = await queryAll<FeedbackRow>(
    env,
    `SELECT id, book_id, chapter_ref, cfi, selected_text, prefix, suffix, kind, body, status, visibility
			 FROM editorial_feedback
			 WHERE book_id = ? AND id IN (${placeholders}) AND status = 'accepted' AND visibility = 'private'`,
    [bookId, ...feedbackIds],
  );

  return rows.map((row) => ({
    id: row.id,
    // Both editorial kinds export as 'comment': EpubExportAnnotation.type only
    // allows 'highlight' | 'comment' | 'bookmark' and validateAnnotations
    // rejects any other value, so the appendix format cannot represent a
    // distinct 'suggestion' type. The suggestion/comment distinction stays in
    // editorial_feedback.kind and revision feedback provenance, not in the
    // exported Web Annotation.
    type: 'comment',
    body: row.body,
    selectedText: row.selected_text,
    chapterRef: row.chapter_ref,
    cfi: row.cfi,
    locatorContext:
      row.prefix || row.suffix ? JSON.stringify({ prefix: row.prefix, suffix: row.suffix }) : null,
  }));
}

function draftConflictResponse(
  c: AuthorContext,
  draft: { publication_json: string; draft_version: number },
): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'CONCURRENCY_CONFLICT',
        message:
          'The manuscript was updated by another session. Please reload to review the latest changes before publishing.',
        currentVersion: draft.draft_version,
        currentDraft: JSON.parse(draft.publication_json) as unknown,
      },
    },
    409,
  );
}

export async function handlePublishManuscript(
  c: AuthorContext,
  body: PublishManuscriptBody,
): Promise<Response> {
  const bookId = c.req.param('id');
  if (!bookId) throw new NotFoundError('Book');
  const book = await queryFirst<{ id: string; slug: string; title: string }>(
    c.env,
    'SELECT id, slug, title FROM books WHERE id = ? AND archived_at IS NULL LIMIT 1',
    [bookId],
  );
  if (!book) throw new NotFoundError('Book');

  const draftRow = await queryFirst<{
    publication_json: string;
    draft_version: number;
    updated_at: string;
  }>(
    c.env,
    'SELECT publication_json, draft_version, updated_at FROM book_manuscript_drafts WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  if (!draftRow) throw new NotFoundError('Manuscript draft');

  // Issue #1700: enforce the staged draft version claim. A publisher who
  // staged draft v4 must not publish v5 saved by another editor after the
  // publish dialog was opened.
  if (draftRow.draft_version !== body.expectedVersion) {
    return draftConflictResponse(c, draftRow);
  }

  const publication = AuthorPublicationSchema.parse(JSON.parse(draftRow.publication_json));
  const assets = await loadPackagedAssets(c.env, book.id, publication);
  let epubBuffer = await packageEpub3(publication, assets, {
    identifier: publication.identifier ?? `urn:uuid:${book.id}`,
    modifiedAt: normalizeDraftTimestamp(draftRow.updated_at),
  });

  // Opt-in editorial feedback annotations (#1703). Default publication remains
  // annotation-free; only explicitly selected accepted feedback is included.
  // Export-time permission and visibility checks are enforced in the lookup.
  if (body.feedbackIds && body.feedbackIds.length > 0) {
    const annotations = await loadSelectedFeedbackAnnotations(c.env, book.id, body.feedbackIds);
    if (annotations.length > 0) {
      epubBuffer = await exportAnnotationsToEpub(epubBuffer, annotations, {
        revisionId: null,
      });
    }
  }

  // Validate archive safety prior to R2 storage.
  try {
    await validateArchive(epubBuffer);
  } catch (error) {
    if (error instanceof ArchiveRejectionError) {
      throw new AppError(
        error.message,
        `ARCHIVE_${error.code.toUpperCase().replace('-', '_')}`,
        archiveRejectionStatusCode(error.code),
      );
    }
    throw error;
  }

  const fileSizeBytes = epubBuffer.byteLength;
  const sha256 = await sha256Hex(epubBuffer);
  const fileId = await deterministicRevisionId(book.id, sha256);
  const storageKey = `books/${book.id}/author-revisions/${sha256}.epub`;
  const now = new Date().toISOString();

  const existingRevision = await queryFirst<{ id: string }>(
    c.env,
    'SELECT id FROM book_files WHERE book_id = ? AND id = ? LIMIT 1',
    [book.id, fileId],
  );
  if (!existingRevision || !(await c.env.BOOKS_BUCKET.head(storageKey))) {
    await c.env.BOOKS_BUCKET.put(storageKey, epubBuffer, {
      httpMetadata: {
        contentType: 'application/epub+zip',
        contentDisposition: `attachment; filename="${book.slug}.epub"`,
      },
      customMetadata: {
        bookId: book.id,
        sha256,
        size: String(fileSizeBytes),
        authoringSource: 'manuscript-editor',
        draftVersion: String(draftRow.draft_version),
      },
    });
  }

  const searchChapters = publication.chapters.map((chapter) => ({
    chapterRef: `chapters/${chapter.id}.xhtml`,
    content: `${chapter.title} ${chapter.contentHtml
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()}`.trim(),
  }));
  const { inserted } = await finalizeBookEpubRevision(c.env, {
    bookId: book.id,
    fileId,
    storageKey,
    originalFilename: `${book.slug}.epub`,
    mimeType: 'application/epub+zip',
    fileSizeBytes,
    sha256,
    epubVersion: '3.0',
    chapters: searchChapters,
    feedbackProvenance: publication.feedbackProvenance,
    createdAt: now,
  });
  const revisionCountRow = await queryFirst<{ count: number }>(
    c.env,
    'SELECT COUNT(*) as count FROM book_files WHERE book_id = ?',
    [book.id],
  );
  const revision = revisionCountRow?.count ?? 1;

  await execute(c.env, 'UPDATE books SET published_at = ?, updated_at = ? WHERE id = ?', [
    now,
    now,
    book.id,
  ]);
  await bumpCacheVersion(c.env);
  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: book.id,
      action: 'manuscript_published',
      payload: { fileId, revision, sha256, fileSizeBytes, reusedRevision: !inserted },
    },
    c.executionCtx,
  );

  return c.json(
    {
      ok: true,
      data: {
        bookId: book.id,
        fileId,
        revision,
        sha256,
        fileSize: fileSizeBytes,
        status: 'published',
      },
    },
    inserted ? 201 : 200,
  );
}
