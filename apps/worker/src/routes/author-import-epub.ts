import type { Context } from 'hono';
import { validateArchive } from '@do-epub-studio/shared/src/archive-validator';
import {
  ArchiveRejectionError,
  archiveRejectionStatusCode,
} from '@do-epub-studio/shared/src/ingest-limits';
import {
  convertEpubToDraft,
  EPUB_DRAFT_IMPORT_LIMITS,
  EpubDraftImportError,
  type EpubToDraftResult,
} from '@do-epub-studio/reader-core/epub-draft';
import { AuthorPublicationSchema, ImportEpubBodySchema } from '@do-epub-studio/shared';
import type { Env, JsonRow } from '../lib/env';
import { queryAll, queryFirst } from '../db/client';
import { AppError, NotFoundError } from '../lib/http-errors';
import { logAudit } from '../audit';
import { importAssetsFromDraft, loadCurrentPublishedEpub } from '../lib/author-import-epub';
import { removeUnreferencedAuthorAssets } from '../lib/author-publication-assets';
export { ImportEpubBodySchema };

type AuthorContext = Context<{
  Bindings: Env;
  Variables: { authorUser: { email: string; id: string; role: string } };
}>;
interface RevisionFeedbackRow extends JsonRow {
  feedback_id: string;
  chapter_id: string;
  kind: string;
  applied_at: string;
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
          'The manuscript was updated by another session. Please reload to review the latest changes.',
        currentVersion: draft.draft_version,
        currentDraft: JSON.parse(draft.publication_json) as unknown,
      },
    },
    409,
  );
}

/**
 * POST /api/author/books/:bookId/import-epub
 *
 * Replaces the current manuscript draft with a draft converted from the
 * book's latest published EPUB. The archive is validated with the same
 * rules as authoring export, eligible media become author assets under the
 * book's quota, and content refs are rewritten to the author-asset scheme.
 * The archive, assets, and conflict response match the manuscript PUT route contract.
 */
export async function handleImportEpub(
  c: AuthorContext,
  body: { expectedVersion: number; previewOnly?: boolean },
): Promise<Response> {
  const bookId = c.req.param('id');
  if (!bookId) throw new NotFoundError('Book');

  const book = await queryFirst<{ id: string; slug: string; title: string }>(
    c.env,
    'SELECT id, slug, title FROM books WHERE id = ? AND archived_at IS NULL LIMIT 1',
    [bookId],
  );
  if (!book) throw new NotFoundError('Book');

  const currentDraft = await queryFirst<{
    publication_json: string;
    draft_version: number;
  }>(
    c.env,
    'SELECT publication_json, draft_version FROM book_manuscript_drafts WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  if (!currentDraft) throw new NotFoundError('Manuscript draft');
  if (currentDraft.draft_version !== body.expectedVersion) {
    return draftConflictResponse(c, currentDraft);
  }

  const publishedEpub = await loadCurrentPublishedEpub(c.env, bookId);
  if (!publishedEpub) throw new NotFoundError('Published EPUB');
  const epubBytes = publishedEpub.bytes;

  try {
    await validateArchive(epubBytes, { limits: EPUB_DRAFT_IMPORT_LIMITS });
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

  const revisionFeedbackRows = await queryAll<RevisionFeedbackRow>(
    c.env,
    `SELECT feedback_id, chapter_id, kind, applied_at
     FROM book_revision_feedback
     WHERE revision_id = ? ORDER BY applied_at, feedback_id`,
    [publishedEpub.revisionId],
  );
  const feedbackProvenance = revisionFeedbackRows.map((row) => {
    if (row.kind !== 'suggestion' && row.kind !== 'comment') {
      throw new AppError(
        'Published revision has invalid feedback provenance',
        'EPUB_IMPORT_INVALID',
        500,
      );
    }
    return {
      feedbackId: row.feedback_id,
      chapterId: row.chapter_id,
      kind: row.kind,
      appliedAt: row.applied_at,
    };
  });

  let conversion: EpubToDraftResult;
  try {
    conversion = await convertEpubToDraft(epubBytes);
  } catch (error) {
    if (error instanceof EpubDraftImportError) {
      throw new AppError(error.message, error.code, 422);
    }
    throw new AppError(
      'Published EPUB could not be converted to an authoring draft',
      'EPUB_IMPORT_INVALID',
      422,
    );
  }

  // Issue #1699: preview mode returns the loss report without mutating
  // draft, asset, or search records. The author sees exactly what would
  // be lost before committing to the import.
  if (body.previewOnly === true) {
    const previewPublication = AuthorPublicationSchema.parse({
      ...conversion.publication,
      feedbackProvenance,
    });
    return c.json({
      ok: true,
      data: {
        bookId,
        preview: true,
        publication: previewPublication,
        warnings: conversion.warnings,
        assetReferencesUnresolved: conversion.assetReferencesUnresolved,
        assetsCandidate: conversion.assets.length,
        chaptersImported: previewPublication.chapters.length,
        truncatedChapters: previewPublication.chapters
          .filter((ch) => ch.contentHtml.length > 0)
          .map((ch) => ch.id),
      },
    });
  }

  const imported = await importAssetsFromDraft(c.env, bookId, conversion);
  const publication = AuthorPublicationSchema.parse({
    ...imported.publication,
    feedbackProvenance,
  });
  const { assetsCreated, assetsSkipped, createdAssets, warnings } = imported;

  const now = new Date().toISOString();
  const newVersion = body.expectedVersion + 1;
  const serializedPublication = JSON.stringify(publication);
  let updatedDraft: { draft_version: number; updated_at: string } | null;
  try {
    updatedDraft = await queryFirst<{ draft_version: number; updated_at: string }>(
      c.env,
      `UPDATE book_manuscript_drafts
         SET publication_json = ?, draft_version = ?, updated_at = ?
         WHERE book_id = ? AND draft_version = ?
         RETURNING draft_version, updated_at`,
      [serializedPublication, newVersion, now, bookId, body.expectedVersion],
    );
  } catch (error) {
    await removeUnreferencedAuthorAssets(c.env, bookId, createdAssets);
    throw error;
  }
  if (!updatedDraft) {
    await removeUnreferencedAuthorAssets(c.env, bookId, createdAssets);
    const latestDraft = await queryFirst<{
      publication_json: string;
      draft_version: number;
    }>(
      c.env,
      'SELECT publication_json, draft_version FROM book_manuscript_drafts WHERE book_id = ? LIMIT 1',
      [bookId],
    );
    if (!latestDraft) throw new NotFoundError('Manuscript draft');
    if (latestDraft.draft_version !== body.expectedVersion) {
      return draftConflictResponse(c, latestDraft);
    }
    throw new NotFoundError('Manuscript draft');
  }

  const chaptersImported = publication.chapters.length;
  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: bookId,
      action: 'manuscript_imported',
      payload: {
        expectedVersion: body.expectedVersion,
        draftVersion: newVersion,
        assetsCreated,
        assetsSkipped,
        chaptersImported,
        warnings: warnings.length,
      },
    },
    c.executionCtx,
  );

  return c.json({
    ok: true,
    data: {
      bookId,
      draftVersion: updatedDraft.draft_version,
      publication,
      assetsCreated,
      assetsSkipped,
      chaptersImported,
      warnings,
    },
  });
}
