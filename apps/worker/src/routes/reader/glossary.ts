import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../../lib/env';
import type { AuthContext } from '../../auth/middleware';
import { queryAll } from '../../db/client';
import { GlossaryTermQuerySchema } from '@do-epub-studio/schema';
import { readerAuth } from '../../middleware/auth';
import { assertBookAccess } from '../../lib/tenant-isolation';
import { getRequestTraceId } from '../../lib/api-error';
import type { JsonRow } from '../../lib/env';

export const glossaryRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

interface GlossaryRow extends JsonRow {
  id: string;
  title: string | null;
  content: string;
  attribution: string | null;
  updated_at: string;
}

function toGlossaryDTO(row: GlossaryRow) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    attribution: row.attribution,
    updatedAt: row.updated_at,
  };
}

/**
 * Escapes SQL LIKE wildcards in untrusted input. Hand-rolled bounded loop —
 * no regex, so the term string has no matching surface (ADR-034).
 */
function escapeLike(term: string): string {
  let out = '';
  for (const ch of term) {
    if (ch === '\\' || ch === '%' || ch === '_') out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

// Reader glossary lookup (GOAP-1434): only creator-verified glossary terms are
// exposed; the route is read-only and book-scoped via assertBookAccess.
glossaryRouter.get(
  '/:bookId/glossary',
  readerAuth,
  zValidator('query', GlossaryTermQuerySchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');

    const mismatch = await assertBookAccess(
      c.env,
      auth,
      bookId,
      c.executionCtx,
      getRequestTraceId(c),
    );
    if (mismatch) return mismatch.response;

    const { term, limit, offset } = c.req.valid('query');
    const args: (string | number)[] = [bookId];
    let sql = `SELECT id, title, content, attribution, updated_at FROM book_references
      WHERE book_id = ? AND kind = 'glossary_term' AND verified = 1`;
    if (term) {
      sql += ` AND lower(title) LIKE ? ESCAPE '\\'`;
      args.push(`%${escapeLike(term.toLowerCase())}%`);
    }
    sql += ` ORDER BY lower(COALESCE(title, content)) ASC, id ASC LIMIT ? OFFSET ?`;
    args.push(limit, offset);

    const rows = await queryAll<GlossaryRow>(c.env, sql, args);
    return c.json({ ok: true, data: rows.map(toGlossaryDTO) });
  },
);
