import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../../lib/env';
import type { AuthContext } from '../../auth/middleware';
import { execute, queryAll, queryFirst, transaction } from '../../db/client';
import { ReadingInsightSyncSchema } from '@do-epub-studio/schema';
import { readerAuth } from '../../middleware/auth';
import { assertBookAccess } from '../../lib/tenant-isolation';
import { getRequestTraceId } from '../../lib/api-error';
import { ForbiddenError, AppError } from '../../lib/http-errors';
import { createRequestContext, logRequestError } from '../../lib/observability';

export const insightsRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

interface InsightRow {
  [key: string]: string | number | null | undefined;
  id: string;
  book_id: string;
  user_email: string;
  bucket_date: string;
  active_minutes: number;
  active_pages: number;
  updated_at: string;
}

insightsRouter.get('/:bookId/insights', readerAuth, async (c) => {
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

  const rows = await queryAll<InsightRow>(
    c.env,
    `SELECT * FROM reading_insights WHERE book_id = ? AND user_email = ? ORDER BY bucket_date DESC LIMIT 30`,
    [bookId, auth.email],
  );

  const totalActiveMinutes = rows.reduce((sum, r) => sum + r.active_minutes, 0);
  const totalActivePages = rows.reduce((sum, r) => sum + r.active_pages, 0);

  const currentStreakDays = computeStreak(rows.map((r) => r.bucket_date));

  const recentActivity = rows
    .slice(0, 7)
    .reverse()
    .map((r) => ({
      date: r.bucket_date,
      activeMinutes: r.active_minutes,
      activePages: r.active_pages,
    }));

  return c.json({
    ok: true,
    data: {
      totalActiveMinutes,
      totalActivePages,
      currentStreakDays,
      recentActivity,
    },
  });
});

insightsRouter.post(
  '/:bookId/insights/sync',
  readerAuth,
  zValidator('json', ReadingInsightSyncSchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');
    const body = c.req.valid('json');

    const mismatch = await assertBookAccess(
      c.env,
      auth,
      bookId,
      c.executionCtx,
      getRequestTraceId(c),
    );
    if (mismatch) return mismatch.response;

    if (!auth.capabilities.canRead) {
      throw new ForbiddenError('Access denied');
    }

    const now = new Date().toISOString();

    try {
      // One batched round-trip per sync. D1 batched statements run in a single
      // transaction: either every upsert commits or none does, and the client
      // replay is idempotent (MAX merge), so a failed batch is simply re-sent.
      await transaction(
        c.env,
        body.buckets.map((bucket) => ({
          sql: `INSERT INTO reading_insights (id, book_id, user_email, bucket_date, active_minutes, active_pages, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id, user_email, bucket_date) DO UPDATE SET
           active_minutes = MAX(reading_insights.active_minutes, excluded.active_minutes),
           active_pages = MAX(reading_insights.active_pages, excluded.active_pages),
           updated_at = excluded.updated_at`,
          args: [
            crypto.randomUUID(),
            bookId,
            auth.email,
            bucket.date,
            bucket.activeMinutes,
            bucket.activePages,
            now,
            now,
          ],
        })),
      );

      return c.json({ ok: true });
    } catch (e) {
      const ctx = createRequestContext(c.req.raw);
      logRequestError(ctx, e, { bookId });
      throw new AppError('Failed to sync insights', 'SYNC_FAILED', 500);
    }
  },
);

// Erases this reader's synced reading activity (all books). Requires an
// explicit body confirmation: it is irreversible server-side. Local copies are
// cleared by the web client separately.
insightsRouter.delete('/insights/sync', readerAuth, async (c) => {
  const auth = c.get('auth');
  let confirm: boolean;
  try {
    const body: { confirm?: unknown } | null = await c.req.json();
    confirm = body?.confirm === true;
  } catch {
    confirm = false;
  }
  if (!confirm) {
    throw new AppError('Confirmation required', 'CONFIRM_REQUIRED', 400);
  }
  const stored = await queryFirst<{ total: number }>(
    c.env,
    'SELECT COUNT(*) AS total FROM reading_insights WHERE lower(user_email) = lower(?)',
    [auth.email],
  );
  await execute(c.env, 'DELETE FROM reading_insights WHERE lower(user_email) = lower(?)', [
    auth.email,
  ]);
  return c.json({ ok: true, data: { deleted: stored?.total ?? 0 } });
});

function computeStreak(dates: string[]): number {
  if (dates.length === 0) return 0;

  const today = new Date().toISOString().slice(0, 10);
  const dateSet = new Set(dates);

  if (!dateSet.has(today)) return 0;

  let streak = 1;
  let current = new Date(today);
  let hasMore = true;

  while (hasMore) {
    current = new Date(current);
    current.setDate(current.getDate() - 1);
    const key = current.toISOString().slice(0, 10);
    if (dateSet.has(key)) {
      streak++;
    } else {
      hasMore = false;
    }
  }

  return streak;
}
