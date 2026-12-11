import type { Context } from 'hono';
import { validateArchive } from '@do-epub-studio/shared/src/archive-validator';
import {
  ArchiveRejectionError,
  archiveRejectionStatusCode,
} from '@do-epub-studio/shared/src/ingest-limits';
import { convertEpubToDraft } from '../../../../packages/reader-core/src/epub-to-draft';
import type { Env } from '../lib/env';
import { queryFirst } from '../db/client';
import { AppError, NotFoundError } from '../lib/http-errors';
import { logAudit } from '../audit';
import { importAssetsFromDraft, loadCurrentPublishedEpub } from '../lib/author-import-epub';

type AuthorContext = Context<{
  Bindings: Env;
  Variables: { authorUser: { email: string; id: string; role: string } };
}>;

/**
 * POST /api/author/books/:bookId/import-epub
 *
 * Replaces the current manuscript draft with a draft converted from the
 * book's latest published EPUB. The archive is validated with the same
 * rules as authoring export, eligible media become author assets under the
 * book's quota, and content refs are rewritten to the author-asset scheme.
 * matching the manuscript PUT route's 409 contract exactly.
 */
export async function handleImportEpub(
  c: AuthorContext,
  body: { expectedVersion: number },
): Promise<Response> {
  const bookId = c.req.param('id');
  if (!bookId) throw new NotFoundError('Book');

  const book = await queryFirst<{ id: string; slug: string; title: string }>(
    c.env,
    'SELECT id, slug, title FROM books WHERE id = ? AND archived_at IS NULL LIMIT 1',
    [bookId],
  );
  if (!book) throw new NotFoundError('Book');

  const epubBytes = await loadCurrentPublishedEpub(c.env, bookId);
  if (!epubBytes) throw new NotFoundError('Published EPUB');

  try {
    await validateArchive(epubBytes);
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

  const conversion = await convertEpubToDraft(epubBytes);
  const { publication, assetsCreated, assetsSkipped, warnings } = await importAssetsFromDraft(
    c.env,
    bookId,
    conversion,
  );

  const now = new Date().toISOString();
  const newVersion = body.expectedVersion + 1;
  const serializedPublication = JSON.stringify(publication);
  const updatedDraft = await queryFirst<{ draft_version: number; updated_at: string }>(
    c.env,
    `UPDATE book_manuscript_drafts
       SET publication_json = ?, draft_version = ?, updated_at = ?
       WHERE book_id = ? AND draft_version = ?
       RETURNING draft_version, updated_at`,
    [serializedPublication, newVersion, now, bookId, body.expectedVersion],
  );
  if (!updatedDraft) {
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
      return c.json(
        {
          ok: false,
          error: {
            code: 'CONCURRENCY_CONFLICT',
            message:
              'The manuscript was updated by another session. Please reload to review the latest changes.',
            currentVersion: currentDraft.draft_version,
            currentDraft: JSON.parse(currentDraft.publication_json) as unknown,
          },
        },
        409,
      );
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
