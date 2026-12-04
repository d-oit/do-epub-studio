import type { Context } from 'hono';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryFirst } from '../db/client';
import { assertBookAccess } from '../lib/tenant-isolation';
import { getRequestTraceId } from '../lib/api-error';
import { ForbiddenError } from '../lib/http-errors';

/**
 * Book-scoped creator gate: valid session + current assignment row for this
 * book. Identity resolves server-side (session email → users.id); a
 * client-supplied creator id is never trusted. The join already selects the
 * user id, so this is one D1 query per request.
 */
export async function requireCreator(
  env: Env,
  auth: AuthContext,
  bookId: string,
): Promise<{ userId: string }> {
  const row = await queryFirst<{ userId: string }>(
    env,
    `SELECT u.id AS userId FROM book_creators bc
     JOIN users u ON u.id = bc.user_id
     WHERE bc.book_id = ? AND u.email = ?`,
    [bookId, auth.email],
  );
  if (!row) {
    throw new ForbiddenError('Access denied');
  }
  return { userId: row.userId };
}

/**
 * Book-scoped access gate used by every creator route: verifies the session
 * holds read access to the book and returns the mismatch response when not.
 */
export async function bookAccessGuard(
  c: Context<{ Bindings: Env; Variables: { auth: AuthContext } }>,
  bookId: string,
): Promise<Response | null> {
  const mismatch = await assertBookAccess(
    c.env,
    c.get('auth'),
    bookId,
    c.executionCtx,
    getRequestTraceId(c),
  );
  return mismatch?.response ?? null;
}
