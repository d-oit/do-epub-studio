import type { Context } from 'hono';
import {
  ApplyFeedbackBodySchema,
  AuthorPublicationSchema,
  type AuthorPublication,
} from '@do-epub-studio/shared';
import type { Env } from '../lib/env';
import { queryFirst, transaction } from '../db/client';
import { AppError, NotFoundError } from '../lib/http-errors';
import { logAudit } from '../audit';
import { assertLegalFeedbackTransition } from '../lib/feedback-transitions';
import { prepareFeedbackApply, type FeedbackRowLike } from '../lib/author-apply-feedback';
export { ApplyFeedbackBodySchema };

type AuthorContext = Context<{
  Bindings: Env;
  Variables: { authorUser: { email: string; id: string; role: string } };
}>;

async function requireBook(c: AuthorContext, bookId: string | undefined): Promise<string> {
  if (!bookId) throw new NotFoundError('Book');
  const book = await queryFirst<{ id: string }>(
    c.env,
    'SELECT id FROM books WHERE id = ? AND archived_at IS NULL LIMIT 1',
    [bookId],
  );
  if (!book) throw new NotFoundError('Book');
  return book.id;
}

async function loadDraft(
  c: AuthorContext,
  bookId: string,
): Promise<{ publication: AuthorPublication; draftVersion: number }> {
  const row = await queryFirst<{ publication_json: string; draft_version: number }>(
    c.env,
    'SELECT publication_json, draft_version FROM book_manuscript_drafts WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  if (!row) throw new NotFoundError('Manuscript draft');
  return {
    publication: AuthorPublicationSchema.parse(JSON.parse(row.publication_json)),
    draftVersion: row.draft_version,
  };
}

function draftConflictResponse(
  c: AuthorContext,
  draftVersion: number,
  publication: AuthorPublication,
): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'CONCURRENCY_CONFLICT',
        message:
          'The manuscript was updated by another session. Please reload to review the latest changes.',
        currentVersion: draftVersion,
        currentDraft: publication,
      },
    },
    409,
  );
}

async function feedbackRowsFor(
  c: AuthorContext,
  bookId: string,
  feedbackIds: string[],
): Promise<FeedbackRowLike[]> {
  const rows: FeedbackRowLike[] = [];
  for (const feedbackId of feedbackIds) {
    const row = await queryFirst<FeedbackRowLike>(
      c.env,
      'SELECT * FROM editorial_feedback WHERE id = ? AND book_id = ?',
      [feedbackId, bookId],
    );
    if (!row) throw new NotFoundError('Feedback');
    rows.push(row);
  }
  return rows;
}

function replaceChapterContent(
  publication: AuthorPublication,
  chapterId: string,
  contentHtml: string,
): AuthorPublication {
  return {
    ...publication,
    chapters: publication.chapters.map((chapter) =>
      chapter.id === chapterId ? { ...chapter, contentHtml } : chapter,
    ),
  };
}

/**
 * POST /api/author/books/:bookId/apply-feedback/preview
 *
 * Read-only resolution of up to 50 feedback items against the expected draft.
 * Never mutates anything.
 */
export async function handleApplyFeedbackPreview(
  c: AuthorContext,
  body: { feedbackIds: string[]; expectedVersion: number },
): Promise<Response> {
  const bookId = await requireBook(c, c.req.param('id'));
  const { publication, draftVersion } = await loadDraft(c, bookId);
  if (draftVersion !== body.expectedVersion) {
    return draftConflictResponse(c, draftVersion, publication);
  }
  const rows = await feedbackRowsFor(c, bookId, body.feedbackIds);
  const items = [];
  let previewPublication = publication;
  for (const row of rows) {
    const outcome = prepareFeedbackApply(previewPublication, row);
    items.push({
      feedbackId: outcome.feedbackId,
      kind: outcome.kind,
      status: outcome.status,
      chapterId: outcome.chapterId,
      chapterTitle: outcome.chapterTitle,
      beforeText: outcome.beforeText,
      afterText: outcome.afterText,
      note: outcome.note,
    });
    if (outcome.chapterContentHtml && outcome.chapterId) {
      previewPublication = replaceChapterContent(
        previewPublication,
        outcome.chapterId,
        outcome.chapterContentHtml,
      );
    }
  }
  return c.json({ ok: true, data: { draftVersion, items } });
}

/**
 * POST /api/author/books/:bookId/apply-feedback
 *
 * Applies accepted suggestions under draft CAS. The draft update, feedback
 * transitions, and feedback events share one D1 batch transaction.
 */
export async function handleApplyFeedback(
  c: AuthorContext,
  body: { feedbackIds: string[]; expectedVersion: number },
): Promise<Response> {
  const bookId = await requireBook(c, c.req.param('id'));
  const { publication, draftVersion } = await loadDraft(c, bookId);
  if (draftVersion !== body.expectedVersion) {
    return draftConflictResponse(c, draftVersion, publication);
  }
  const rows = await feedbackRowsFor(c, bookId, body.feedbackIds);
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const applied: { feedbackId: string; status: string; chapterId: string }[] = [];
  const skipped: { feedbackId: string; reason: string }[] = [];
  let nextPublication = publication;

  for (const row of rows) {
    const outcome = prepareFeedbackApply(nextPublication, row);
    if (outcome.reason) {
      skipped.push({ feedbackId: outcome.feedbackId, reason: outcome.reason });
      continue;
    }
    if (!outcome.chapterId) {
      skipped.push({ feedbackId: outcome.feedbackId, reason: 'unresolvable' });
      continue;
    }
    if (outcome.chapterContentHtml) {
      nextPublication = replaceChapterContent(
        nextPublication,
        outcome.chapterId,
        outcome.chapterContentHtml,
      );
    }
    applied.push({
      feedbackId: outcome.feedbackId,
      status: outcome.status,
      chapterId: outcome.chapterId,
    });
  }

  if (applied.length === 0) {
    return c.json({
      ok: true,
      data: { draftVersion, publication, applied, skipped },
    });
  }

  const now = new Date().toISOString();
  const provenance = applied.map((item) => ({
    feedbackId: item.feedbackId,
    chapterId: item.chapterId,
    appliedAt: now,
    kind: 'suggestion' as const,
  }));
  const parsedPublication = AuthorPublicationSchema.safeParse({
    ...nextPublication,
    feedbackProvenance: [...(publication.feedbackProvenance ?? []), ...provenance],
  });
  if (!parsedPublication.success) {
    throw new AppError(
      'The manuscript has reached its feedback provenance limit',
      'FEEDBACK_PROVENANCE_LIMIT',
      422,
    );
  }
  nextPublication = parsedPublication.data;

  const transitionRows = applied.map((item) => {
    const row = rowById.get(item.feedbackId);
    if (!row) throw new NotFoundError('Feedback');
    assertLegalFeedbackTransition(row.kind, row.status, 'resolved', 'author-apply');
    return {
      feedbackId: item.feedbackId,
      expectedStatus: row.status,
      eventId: crypto.randomUUID(),
    };
  });
  const transitionJson = JSON.stringify(transitionRows);
  const serializedPublication = JSON.stringify(nextPublication);
  const newVersion = draftVersion + 1;
  const transactionResults = await transaction(c.env, [
    {
      sql: `UPDATE book_manuscript_drafts
            SET publication_json = ?, draft_version = ?, updated_at = ?
            WHERE book_id = ? AND draft_version = ?
              AND (
                SELECT COUNT(*)
                FROM json_each(?) AS selected
                JOIN editorial_feedback AS feedback
                  ON feedback.id = json_extract(selected.value, '$.feedbackId')
                WHERE feedback.book_id = ?
                  AND feedback.kind = 'suggestion'
                  AND feedback.status = json_extract(selected.value, '$.expectedStatus')
              ) = ?
            RETURNING draft_version, updated_at`,
      args: [
        serializedPublication,
        newVersion,
        now,
        bookId,
        draftVersion,
        transitionJson,
        bookId,
        applied.length,
      ],
    },
    {
      sql: `INSERT INTO feedback_events (id, feedback_id, actor_email, event, created_at)
            SELECT json_extract(selected.value, '$.eventId'), feedback.id, ?, 'resolved', ?
            FROM json_each(?) AS selected
            JOIN editorial_feedback AS feedback
              ON feedback.id = json_extract(selected.value, '$.feedbackId')
            WHERE changes() = 1
              AND feedback.book_id = ?
              AND feedback.kind = 'suggestion'
              AND feedback.status = json_extract(selected.value, '$.expectedStatus')
              AND EXISTS (
                SELECT 1 FROM book_manuscript_drafts AS draft
                WHERE draft.book_id = ?
                  AND draft.draft_version = ?
                  AND draft.publication_json = ?
              )`,
      args: [
        c.get('authorUser').email,
        now,
        transitionJson,
        bookId,
        bookId,
        newVersion,
        serializedPublication,
      ],
    },
    {
      sql: `UPDATE editorial_feedback
            SET status = 'resolved', updated_at = ?
            WHERE book_id = ? AND kind = 'suggestion' AND changes() = ?
              AND EXISTS (
                SELECT 1 FROM json_each(?) AS selected
                WHERE json_extract(selected.value, '$.feedbackId') = editorial_feedback.id
                  AND json_extract(selected.value, '$.expectedStatus') = editorial_feedback.status
              )
              AND EXISTS (
                SELECT 1 FROM book_manuscript_drafts AS draft
                WHERE draft.book_id = ?
                  AND draft.draft_version = ?
                  AND draft.publication_json = ?
              )`,
      args: [
        now,
        bookId,
        applied.length,
        transitionJson,
        bookId,
        newVersion,
        serializedPublication,
      ],
    },
  ]);
  const updatedDraft = transactionResults[0]?.results?.[0] as
    { draft_version: number; updated_at: string } | undefined;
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
    return draftConflictResponse(
      c,
      currentDraft.draft_version,
      AuthorPublicationSchema.parse(JSON.parse(currentDraft.publication_json)),
    );
  }

  for (const item of applied) {
    const row = rowById.get(item.feedbackId);
    if (!row) continue;
    await logAudit(
      c.env,
      {
        entityType: 'editorial-feedback',
        entityId: item.feedbackId,
        action: 'applied',
        actorEmail: c.get('authorUser').email,
        payload: { bookId, kind: row.kind, from: row.status, to: 'resolved' },
      },
      c.executionCtx,
    );
  }

  return c.json({
    ok: true,
    data: {
      draftVersion: updatedDraft.draft_version,
      publication: nextPublication,
      applied,
      skipped,
    },
  });
}
