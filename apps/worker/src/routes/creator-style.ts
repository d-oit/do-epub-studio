import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryFirst, execute } from '../db/client';
import { logAudit } from '../audit';
import { StyleProfileSchema } from '@do-epub-studio/schema';
import { readerAuth } from '../middleware/auth';
import type { JsonRow } from '../lib/env';
import { requireCreator, bookAccessGuard } from './creator-shared';

export const styleRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

styleRouter.get('/creator/books/:bookId/style', readerAuth, async (c) => {
  const bookId = c.req.param('bookId');
  const auth = c.get('auth');

  const denied = await bookAccessGuard(c, bookId);
  if (denied) return denied;
  await requireCreator(c.env, auth, bookId);

  const row = await queryFirst<JsonRow>(c.env, `SELECT * FROM style_profile WHERE book_id = ?`, [
    bookId,
  ]);
  if (!row) {
    return c.json({ ok: true, data: null });
  }
  return c.json({
    ok: true,
    data: {
      language: row.language ?? null,
      narrativePerson: row.narrative_person ?? null,
      tense: row.tense ?? null,
      dialogueConventions: row.dialogue_conventions ?? null,
      dialectNotes: row.dialect_notes ?? null,
      terminology: row.terminology ?? null,
      intentionalExceptions: row.intentional_exceptions ?? null,
      status: row.status,
      approvedBy: row.approved_by ?? null,
      approvedAt: row.approved_at ?? null,
      revision: row.revision,
    },
  });
});

styleRouter.put(
  '/creator/books/:bookId/style',
  readerAuth,
  zValidator('json', StyleProfileSchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    await requireCreator(c.env, auth, bookId);

    const body = c.req.valid('json');
    const now = new Date().toISOString();
    const existing = await queryFirst<JsonRow>(
      c.env,
      `SELECT revision FROM style_profile WHERE book_id = ?`,
      [bookId],
    );

    const approved = body.status === 'approved';
    await execute(
      c.env,
      `INSERT INTO style_profile
        (book_id, language, narrative_person, tense, dialogue_conventions, dialect_notes, terminology, intentional_exceptions, status, approved_by, approved_at, revision, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(book_id) DO UPDATE SET
         language = excluded.language,
         narrative_person = excluded.narrative_person,
         tense = excluded.tense,
         dialogue_conventions = excluded.dialogue_conventions,
         dialect_notes = excluded.dialect_notes,
         terminology = excluded.terminology,
         intentional_exceptions = excluded.intentional_exceptions,
         status = excluded.status,
         approved_by = excluded.approved_by,
         approved_at = excluded.approved_at,
         revision = style_profile.revision + 1,
         updated_at = excluded.updated_at`,
      [
        bookId,
        body.language ?? null,
        body.narrativePerson ?? null,
        body.tense ?? null,
        body.dialogueConventions ?? null,
        body.dialectNotes ?? null,
        body.terminology ?? null,
        body.intentionalExceptions ?? null,
        body.status,
        approved ? auth.email : null,
        approved ? now : null,
        now,
      ],
    );

    await logAudit(
      c.env,
      {
        entityType: 'style-profile',
        entityId: bookId,
        action: approved ? 'approved' : 'updated',
        actorEmail: auth.email,
        payload: { bookId, revision: ((existing?.revision as number | undefined) ?? 0) + 1 },
      },
      c.executionCtx,
    );

    return c.json({
      ok: true,
      data: {
        bookId,
        status: body.status,
        approvedBy: approved ? auth.email : null,
        approvedAt: approved ? now : null,
        revision: ((existing?.revision as number | undefined) ?? 0) + 1,
      },
    });
  },
);
