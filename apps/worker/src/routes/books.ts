import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import { queryFirst, queryAll } from '../db/client';
import type { AuthContext } from '../auth/middleware';
import { readerAuth } from '../middleware/auth';
import { assertBookAccess } from '../lib/tenant-isolation';
import { generateSignedUrl } from '../storage/signed-url';
import { getRequestTraceId } from '../lib/api-error';
import { NotFoundError, ForbiddenError } from '../lib/http-errors';
import { LibraryQuerySchema } from '@do-epub-studio/schema';

export const booksRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

booksRouter.get('/', readerAuth, zValidator('query', LibraryQuerySchema), async (c) => {
  const auth = c.get('auth');
  const { limit, offset, sort, q } = c.req.valid('query');

  // Base authorization filter — always applied regardless of search query.
  const baseWhere = `WHERE b.archived_at IS NULL
    AND g.email = ?
    AND g.revoked_at IS NULL
    AND (g.expires_at IS NULL OR g.expires_at > datetime('now'))`;

  // Scoped title/author search (#1691). Uses LIKE with escaped wildcards;
  // the query is bounded to 255 chars by the schema. Search runs server-side
  // so results span all authorized pages, not just the current 50 in memory.
  // Wildcard escaping is regex-free (replaceAll chain, backslash first) per
  // ADR-034: no raw regex ever runs on untrusted input.
  const searchClause = q
    ? ` AND (LOWER(b.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(b.author_name) LIKE LOWER(?) ESCAPE '\\')`
    : '';
  const escapedQuery = q
    ? `%${q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
    : '';
  const whereClause = baseWhere + searchClause;
  const queryParams: (string | number)[] = q
    ? [auth.email, escapedQuery, escapedQuery]
    : [auth.email];

  const countResult = await queryAll<{ cnt: number }>(
    c.env,
    `SELECT COUNT(*) as cnt
     FROM books b
     JOIN book_access_grants g ON b.id = g.book_id
     ${whereClause}`,
    queryParams,
  );
  const total = countResult[0]?.cnt ?? 0;

  // Issue #1658: opt-in resume ordering over the existing per-reader progress
  // join. Unfinished books (0 < percent < 100) rank first by latest progress
  // update; the second key is NULL for every other row so completed and
  // untouched books all tie there and fall through to creation time and book
  // id, preserving their default relative order. Consecutive pages over
  // unchanged data therefore have no gaps or duplicates. Rows whose progress
  // belongs to someone else never join (the join is scoped to the grantee
  // email), and revoked/expired grants are excluded by the where clause above.
  // Refresh behavior: the order is computed per request, so a progress update
  // between two page requests can move a row across the page boundary —
  // clients must treat appended pages as a fresh snapshot, not a stable
  // continuation.
  const orderBy =
    sort === 'resume'
      ? `ORDER BY
           CASE WHEN rp.progress_percent > 0 AND rp.progress_percent < 100 THEN 0 ELSE 1 END,
           CASE WHEN rp.progress_percent > 0 AND rp.progress_percent < 100 THEN rp.updated_at END DESC,
           b.created_at DESC,
           b.id DESC`
      : 'ORDER BY b.created_at DESC';

  const books = await queryAll(
    c.env,
    `SELECT b.id, b.slug, b.title, b.author_name, b.visibility, b.cover_image_url,
            b.description, b.language,
            rp.progress_percent, rp.updated_at as progress_updated_at
     FROM books b
     JOIN book_access_grants g ON b.id = g.book_id
     LEFT JOIN reading_progress rp ON rp.book_id = b.id AND rp.user_email = g.email
     ${whereClause}
     ${orderBy}
     LIMIT ? OFFSET ?`,
    [...queryParams, limit, offset],
  );

  const page = Math.floor(offset / limit) + 1;
  return c.json({
    ok: true,
    data: {
      items: books.map((row) => ({
        id: row.id as string,
        slug: row.slug as string,
        title: row.title as string,
        authorName: (row.author_name as string | null) ?? null,
        visibility: row.visibility as string,
        coverImageUrl: (row.cover_image_url as string | null) ?? null,
        description: (row.description as string | null) ?? null,
        language: row.language as string,
        progressPercent: row.progress_percent != null ? (row.progress_percent as number) : 0,
        progressUpdatedAt: (row.progress_updated_at as string | null) ?? null,
      })),
      total,
      page,
      pageSize: limit,
      hasMore: offset + books.length < total,
    },
  });
});

booksRouter.get('/:id', readerAuth, async (c) => {
  const id = c.req.param('id');
  const auth = c.get('auth');

  // Resolve the URL param (id OR slug) to the canonical book id BEFORE the
  // tenant-isolation guard, for the reason spelled out at `/:id/file-url`
  // below: assertBookAccess compares against the session's UUID
  // (auth.bookId) and queries book_access_grants.book_id with the raw param,
  // so a slug could never match and an authorised reader was refused with
  // BOOK_SESSION_MISMATCH for the very book their session grants. The route
  // contract already accepted both shapes — the id-OR-slug lookup below did —
  // so resolving first changes no URL that worked, and makes this route agree
  // with its sibling.
  const resolved = await queryFirst<{ id: string }>(
    c.env,
    `SELECT id FROM books WHERE (id = ? OR slug = ?) AND archived_at IS NULL LIMIT 1`,
    [id, id],
  );
  if (!resolved) {
    throw new NotFoundError('Book');
  }

  const mismatch = await assertBookAccess(
    c.env,
    auth,
    resolved.id,
    c.executionCtx,
    getRequestTraceId(c),
  );
  if (mismatch) return mismatch.response;

  const book = await queryFirst(
    c.env,
    `SELECT b.* FROM books b
     JOIN book_access_grants g ON b.id = g.book_id
     WHERE (b.id = ? OR b.slug = ?)
     AND b.archived_at IS NULL
     AND g.email = ?
     AND g.revoked_at IS NULL
     AND (g.expires_at IS NULL OR g.expires_at > datetime('now'))
     LIMIT 1`,
    [id, id, auth.email],
  );

  if (!book) {
    throw new NotFoundError('Book');
  }

  return c.json({
    ok: true,
    data: {
      id: book.id as string,
      slug: book.slug as string,
      title: book.title as string,
      authorName: (book.author_name as string) ?? null,
      description: (book.description as string) ?? null,
      language: book.language as string,
      visibility: book.visibility as string,
      coverImageUrl: (book.cover_image_url as string) ?? null,
    },
  });
});

booksRouter.post('/:id/file-url', readerAuth, async (c) => {
  const id = c.req.param('id');
  const auth = c.get('auth');

  if (!auth.capabilities.canRead) {
    throw new ForbiddenError('Read access denied');
  }

  // Resolve the URL param (id OR slug — the lookup below accepts both) to the
  // canonical book id BEFORE the tenant-isolation guard: assertBookAccess
  // compares against the session's UUID (auth.bookId) and queries
  // book_access_grants.book_id with the raw param, so a slug would never
  // match. Resolving first keeps assertBookAccess strictly UUID-based.
  const book = await queryFirst(
    c.env,
    `SELECT b.id, b.slug FROM books b
     JOIN book_access_grants g ON b.id = g.book_id
     WHERE (b.id = ? OR b.slug = ?)
     AND b.archived_at IS NULL
     AND g.email = ?
     AND g.revoked_at IS NULL
     LIMIT 1`,
    [id, id, auth.email],
  );

  if (!book) {
    throw new NotFoundError('Book');
  }

  const mismatch = await assertBookAccess(
    c.env,
    auth,
    book.id as string,
    c.executionCtx,
    getRequestTraceId(c),
  );
  if (mismatch) return mismatch.response;

  const file = await queryFirst(
    c.env,
    `SELECT id, storage_key FROM book_files WHERE book_id = ? ORDER BY created_at DESC LIMIT 1`,
    [book.id as string],
  );

  if (!file) {
    throw new NotFoundError('BookFile');
  }

  const signedResponse = await generateSignedUrl(
    c.env,
    book.id as string,
    file.storage_key as string,
  );

  return c.json({
    ok: true,
    data: {
      // Readers need the file identity to anchor editorial feedback to the
      // exact source (COL-03): the id is validated server-side on submit and
      // its stored SHA-256 becomes the retained source identity.
      fileId: file.id as string,
      url: signedResponse.url,
      expiresAt: signedResponse.expiresAt,
      fileSize: signedResponse.fileSize,
      mimeType: signedResponse.mimeType,
    },
  });
});
