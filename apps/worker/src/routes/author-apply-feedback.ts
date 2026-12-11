import type { Context } from 'hono';
import { AuthorPublicationSchema, type AuthorPublication } from '@do-epub-studio/shared';
import type { Env } from '../lib/env';
import { execute, queryFirst } from '../db/client';
import { NotFoundError } from '../lib/http-errors';
import { logAudit } from '../audit';
import { assertLegalFeedbackTransition } from '../lib/feedback-transitions';
import {
  prepareFeedbackApply,
  resolveFeedbackItem,
  type FeedbackRowLike,
} from '../lib/author-apply-feedback';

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

/**
 * POST /api/author/books/:bookId/apply-feedback/preview
 *
 * Read-only resolution of up to 50 feedback items against the current draft.
 * Never mutates anything.
 */
export async function handleApplyFeedbackPreview(
  c: AuthorContext,
  body: { feedbackIds: string[]; expectedVersion: number },
): Promise<Response> {
  const bookId = await requireBook(c, c.req.param('id'));
  const { publication, draftVersion } = await loadDraft(c, bookId);
  const rows = await feedbackRowsFor(c, bookId, body.feedbackIds);
  const items = rows.map((row) => resolveFeedbackItem(publication, row));
  return c.json({ ok: true, data: { draftVersion, items } });
}

/**
 * POST /api/author/books/:bookId/apply-feedback
 *
 * Applies accepted suggestions (splice into chapter content) and comments
 * (provenance only) to the draft under CAS, then transitions the applied
 * feedback rows to `resolved` through the legal-transition path with a
 * feedback_events entry and audit trail.
 */
export async function handleApplyFeedback(
  c: AuthorContext,
  body: { feedbackIds: string[]; expectedVersion: number },
): Promise<Response> {
  const bookId = await requireBook(c, c.req.param('id'));
  const { publication } = await loadDraft(c, bookId);
  const rows = await feedbackRowsFor(c, bookId, body.feedbackIds);
  const kindByFeedbackId = new Map(rows.map((row) => [row.id, row.kind]));

  const outcomes = rows.map((row) => prepareFeedbackApply(publication, row));

  const applied: { feedbackId: string; status: string; chapterId: string | null }[] = [];
  const skipped: { feedbackId: string; reason: string }[] = [];
  const contentByChapter = new Map<string, string>();
  for (const outcome of outcomes) {
    if (outcome.reason) {
      skipped.push({ feedbackId: outcome.feedbackId, reason: outcome.reason });
      continue;
    }
    if (!outcome.chapterId) {
      skipped.push({ feedbackId: outcome.feedbackId, reason: 'not-accepted' });
      continue;
    }
    if (outcome.chapterContentHtml) {
      contentByChapter.set(outcome.chapterId, outcome.chapterContentHtml);
    }
    applied.push({
      feedbackId: outcome.feedbackId,
      status: outcome.status,
      chapterId: outcome.chapterId,
    });
  }
  const now = new Date().toISOString();
  const provenance = applied.map((item) => ({
    feedbackId: item.feedbackId,
    chapterId: item.chapterId ?? '',
    appliedAt: now,
    kind: kindByFeedbackId.get(item.feedbackId) ?? 'suggestion',
  }));
  const nextPublication: AuthorPublication = {
    ...publication,
    chapters: publication.chapters.map((chapter) => {
      const nextHtml = contentByChapter.get(chapter.id);
      return nextHtml ? { ...chapter, contentHtml: nextHtml } : chapter;
    }),
    feedbackProvenance: [...(publication.feedbackProvenance ?? []), ...provenance],
  };

  const newVersion = body.expectedVersion + 1;
  const updatedDraft = await queryFirst<{ draft_version: number; updated_at: string }>(
    c.env,
    `UPDATE book_manuscript_drafts
       SET publication_json = ?, draft_version = ?, updated_at = ?
       WHERE book_id = ? AND draft_version = ?
       RETURNING draft_version, updated_at`,
    [JSON.stringify(nextPublication), newVersion, now, bookId, body.expectedVersion],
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

  // Mark applied feedback resolved only through legal transitions, then
  // record the event and audit trail.
  for (const item of applied) {
    const row = rows.find((candidate) => candidate.id === item.feedbackId);
    if (!row) continue;
    assertLegalFeedbackTransition(row.kind, row.status, 'resolved');
    await execute(
      c.env,
      'UPDATE editorial_feedback SET status = ?, updated_at = ? WHERE id = ? AND book_id = ?',
      ['resolved', now, item.feedbackId, bookId],
    );
    await execute(
      c.env,
      `INSERT INTO feedback_events (id, feedback_id, actor_email, event, created_at)
       VALUES (?, ?, ?, 'resolved', ?)`,
      [crypto.randomUUID(), item.feedbackId, c.get('authorUser').email, now],
    );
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
