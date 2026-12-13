import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryFirst, queryAll, execute } from '../db/client';
import { logAudit } from '../audit';
import {
  ReferenceCreateSchema,
  ReferenceUpdateSchema,
  ReferenceVerifySchema,
  ReferenceListQuerySchema,
} from '@do-epub-studio/schema';
import { readerAuth } from '../middleware/auth';
import { NotFoundError, AppError } from '../lib/http-errors';
import type { JsonRow } from '../lib/env';
import { requireCreator, bookAccessGuard } from './creator-shared';
import { normalizeTitleKey } from '@do-epub-studio/shared';

export const referencesRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

interface ReferenceRow extends JsonRow {
  id: string;
  book_id: string;
  kind: string;
  title: string | null;
  content: string;
  attribution: string | null;
  source_url: string | null;
  origin: string;
  verified: number;
  revision: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

function toReferenceDTO(row: ReferenceRow): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    attribution: row.attribution,
    sourceUrl: row.source_url,
    origin: row.origin,
    verified: row.verified === 1,
    revision: row.revision,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

referencesRouter.get(
  '/creator/books/:bookId/references',
  readerAuth,
  zValidator('query', ReferenceListQuerySchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    await requireCreator(c.env, auth, bookId);

    const { kind, limit, offset } = c.req.valid('query');
    const args: (string | number)[] = [bookId];
    let sql = `SELECT * FROM book_references WHERE book_id = ?`;
    if (kind) {
      sql += ` AND kind = ?`;
      args.push(kind);
    }
    sql += ` ORDER BY created_at DESC LIMIT ? OFFSET ?`;
    args.push(limit, offset);

    const rows = await queryAll<ReferenceRow>(c.env, sql, args);
    return c.json({ ok: true, data: rows.map(toReferenceDTO) });
  },
);

referencesRouter.post(
  '/creator/books/:bookId/references',
  readerAuth,
  zValidator('json', ReferenceCreateSchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    await requireCreator(c.env, auth, bookId);

    const body = c.req.valid('json');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    // External citations are born unverified; book/creator origins are
    // creator-curated by definition and start verified.
    const verified = body.origin === 'external' ? 0 : 1;

    await execute(
      c.env,
      `INSERT INTO book_references
        (id, book_id, kind, title, title_normalized, content, attribution, source_url, origin, verified, revision, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [
        id,
        bookId,
        body.kind,
        body.title ?? null,
        normalizeTitleKey(body.title),
        body.content,
        auth.email,
        body.sourceUrl ?? null,
        body.origin,
        verified,
        auth.email,
        now,
        now,
      ],
    );

    await logAudit(
      c.env,
      {
        entityType: 'book-reference',
        entityId: id,
        action: 'created',
        actorEmail: auth.email,
        payload: { bookId, kind: body.kind, origin: body.origin },
      },
      c.executionCtx,
    );

    const row = await queryFirst<ReferenceRow>(
      c.env,
      `SELECT * FROM book_references WHERE id = ?`,
      [id],
    );
    if (!row) {
      throw new NotFoundError('Reference');
    }
    return c.json({ ok: true, data: toReferenceDTO(row) }, 201);
  },
);

referencesRouter.patch(
  '/creator/books/:bookId/references/:id',
  readerAuth,
  zValidator('json', ReferenceUpdateSchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const id = c.req.param('id');
    const auth = c.get('auth');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    await requireCreator(c.env, auth, bookId);

    const row = await queryFirst<ReferenceRow>(
      c.env,
      `SELECT * FROM book_references WHERE id = ? AND book_id = ?`,
      [id, bookId],
    );
    if (!row) {
      throw new NotFoundError('Reference');
    }

    const body = c.req.valid('json');
    const now = new Date().toISOString();
    // Any edit bumps the revision: feedback that pinned the old revision
    // then shows the honest "reference updated since" drift marker.
    const title = body.title ?? row.title;
    await execute(
      c.env,
      `UPDATE book_references
       SET title = ?, title_normalized = ?, content = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND book_id = ?`,
      [title, normalizeTitleKey(title), body.content ?? row.content, now, id, bookId],
    );

    await logAudit(
      c.env,
      {
        entityType: 'book-reference',
        entityId: id,
        action: 'updated',
        actorEmail: auth.email,
        payload: { bookId },
      },
      c.executionCtx,
    );

    const updated = await queryFirst<ReferenceRow>(
      c.env,
      `SELECT * FROM book_references WHERE id = ?`,
      [id],
    );
    if (!updated) {
      throw new NotFoundError('Reference');
    }
    return c.json({ ok: true, data: toReferenceDTO(updated) });
  },
);

referencesRouter.delete('/creator/books/:bookId/references/:id', readerAuth, async (c) => {
  const bookId = c.req.param('bookId');
  const id = c.req.param('id');
  const auth = c.get('auth');

  const denied = await bookAccessGuard(c, bookId);
  if (denied) return denied;
  await requireCreator(c.env, auth, bookId);

  const row = await queryFirst<ReferenceRow>(
    c.env,
    `SELECT * FROM book_references WHERE id = ? AND book_id = ?`,
    [id, bookId],
  );
  if (!row) {
    throw new NotFoundError('Reference');
  }

  await execute(c.env, `DELETE FROM book_references WHERE id = ? AND book_id = ?`, [id, bookId]);
  await logAudit(
    c.env,
    {
      entityType: 'book-reference',
      entityId: id,
      action: 'deleted',
      actorEmail: auth.email,
      payload: { bookId, kind: row.kind },
    },
    c.executionCtx,
  );

  return c.json({ ok: true, data: { id } });
});

referencesRouter.post(
  '/creator/books/:bookId/references/:id/verify',
  readerAuth,
  zValidator('json', ReferenceVerifySchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const id = c.req.param('id');
    const auth = c.get('auth');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    await requireCreator(c.env, auth, bookId);

    const row = await queryFirst<ReferenceRow>(
      c.env,
      `SELECT * FROM book_references WHERE id = ? AND book_id = ?`,
      [id, bookId],
    );
    if (!row) {
      throw new NotFoundError('Reference');
    }
    if (row.origin !== 'external') {
      throw new AppError('Only external citations carry verification state', 'NOT_EXTERNAL', 422);
    }

    const body = c.req.valid('json');
    const now = new Date().toISOString();
    // Verification state changes always append the evidence note to the
    // content — the record shows WHY it was (un)verified, not just that.
    const stamp = body.verified ? 'verified' : 'unverified';
    const appended = `${row.content}\n[${stamp} ${now.slice(0, 10)}: ${body.evidenceNote}]`;

    await execute(
      c.env,
      `UPDATE book_references SET verified = ?, content = ?, updated_at = ? WHERE id = ? AND book_id = ?`,
      [body.verified ? 1 : 0, appended, now, id, bookId],
    );
    await logAudit(
      c.env,
      {
        entityType: 'book-reference',
        entityId: id,
        action: body.verified ? 'verified' : 'unverified',
        actorEmail: auth.email,
        payload: { bookId },
      },
      c.executionCtx,
    );

    const updated = await queryFirst<ReferenceRow>(
      c.env,
      `SELECT * FROM book_references WHERE id = ?`,
      [id],
    );
    if (!updated) {
      throw new NotFoundError('Reference');
    }
    return c.json({ ok: true, data: toReferenceDTO(updated) });
  },
);
