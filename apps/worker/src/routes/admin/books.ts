import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { CreateBookSchema, UpdateBookSchema } from '@do-epub-studio/shared';
import type { Env, JsonRow } from '../../lib/env';
import { execute, queryFirst, queryAll, transaction } from '../../db/client';
import { logAudit } from '../../audit';
import {
  UploadCompleteSchema,
  BookIndexSchema,
  RevisionMigrateSchema,
} from '@do-epub-studio/schema';
import { adminAuth } from '../../middleware/auth';
import { requireStepUp } from '../../middleware/step-up';
import { bumpCacheVersion } from '../../lib/edge-cache';
import { replaceBookSearchIndex } from '../../lib/book-search-index';
import { NotFoundError, AppError, ConflictError } from '../../lib/http-errors';
import { createRequestContext, logRequestError } from '../../lib/observability';
import { handleBookFileUpload } from './books-upload';
import { handleGetBookRevisions, handleMigrateBookRevision } from './books-revisions';
import { finalizeBookEpubRevision } from '../../lib/epub-revisions';
import {
  handleDownloadRevisionReport,
  handleGetRevisionReport,
  handleListRevisionReports,
  handleRetryRevisionValidation,
  handleUpdateRevisionRemediation,
} from './books-validation';

export const booksRouter = new Hono<{
  Bindings: Env;
  Variables: { adminUser: { email: string; id: string; role: string } };
}>();

interface AdminBookRow extends JsonRow {
  id: string;
  slug: string;
  title: string;
  author_name: string | null;
  description: string | null;
  language: string;
  visibility: string;
  cover_image_url: string | null;
  published_at: string | null;
}

/**
 * Admin book inventory consumed by `AdminBookResponsesPage` and the grants
 * book selector (`fetchAdminBooks`). Archived books are excluded: archive is a
 * soft delete, so a book removed here must not reappear in either surface.
 */
booksRouter.get('/', adminAuth, async (c) => {
  const rows = await queryAll<AdminBookRow>(
    c.env,
    `SELECT id, slug, title, author_name, description, language, visibility,
            cover_image_url, published_at
     FROM books
     WHERE archived_at IS NULL
     ORDER BY created_at DESC`,
    [],
  );

  return c.json({
    ok: true,
    data: rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      authorName: row.author_name ?? null,
      description: row.description ?? null,
      language: row.language,
      visibility: row.visibility,
      coverImageUrl: row.cover_image_url ?? null,
      publishedAt: row.published_at ?? null,
    })),
  });
});

booksRouter.post('/', adminAuth, zValidator('json', CreateBookSchema), async (c) => {
  const body = c.req.valid('json');
  const adminUser = c.get('adminUser');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const slug = body.slug.toLowerCase();

  // A duplicate slug is a client conflict, not an internal error: the raw
  // UNIQUE violation surfaced as a generic 500 with no actionable message.
  const existing = await queryFirst<{ id: string }>(
    c.env,
    `SELECT id FROM books WHERE slug = ? LIMIT 1`,
    [slug],
  );
  if (existing) {
    throw new ConflictError(`A book with slug "${slug}" already exists`);
  }

  await execute(
    c.env,
    `INSERT INTO books (id, slug, title, author_name, description, language, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      slug,
      body.title,
      body.authorName ?? null,
      body.description ?? null,
      body.language ?? 'en',
      body.visibility ?? 'private',
      now,
      now,
    ],
  );

  let baseUrl = c.env.APP_BASE_URL;
  while (baseUrl.endsWith('/')) {
    baseUrl = baseUrl.slice(0, -1);
  }
  const uploadUrl = `${baseUrl}/api/admin/books/${id}/upload`;

  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: id,
      action: 'created',
      actorEmail: adminUser.email,
      payload: { slug: body.slug, title: body.title },
    },
    c.executionCtx,
  );

  return c.json(
    {
      ok: true,
      data: { id, slug: body.slug, title: body.title, uploadUrl },
    },
    201,
  );
});

// ADR-234 sensitive-action "book file upload": ingests a new EPUB into R2.
booksRouter.put('/:id/upload', adminAuth, requireStepUp, handleBookFileUpload);

// ADR-234 sensitive-action "book file upload" (finalize): records the uploaded
// file row and invalidates the edge cache.
booksRouter.post(
  '/:id/upload-complete',
  adminAuth,
  requireStepUp,
  zValidator('json', UploadCompleteSchema),
  async (c) => {
    const bookId = c.req.param('id');
    const body = c.req.valid('json');
    const object = await c.env.BOOKS_BUCKET.head(body.storageKey);
    const fileSizeBytes = object?.size ?? body.fileSizeBytes ?? 0;
    if (fileSizeBytes > 100 * 1024 * 1024) {
      throw new AppError('Uploaded file exceeds the EPUB size limit', 'VALIDATION_ERROR', 400);
    }
    const fileId = crypto.randomUUID();
    const now = new Date().toISOString();

    await finalizeBookEpubRevision(c.env, {
      bookId,
      fileId,
      storageKey: body.storageKey,
      originalFilename: body.originalFilename,
      mimeType: body.mimeType ?? 'application/epub+zip',
      fileSizeBytes,
      sha256: body.sha256 ?? null,
      epubVersion: body.epubVersion ?? null,
      validationResults: body.validationResults,
      chapters: body.chapters,
      createdAt: now,
    });
    await bumpCacheVersion(c.env);
    await logAudit(
      c.env,
      {
        entityType: 'book',
        entityId: bookId,
        action: 'file_uploaded',
        payload: { fileId, storageKey: body.storageKey },
      },
      c.executionCtx,
    );

    return c.json({ ok: true, data: { id: fileId, storageKey: body.storageKey } }, 201);
  },
);

booksRouter.post(
  '/:id/index',
  adminAuth,
  requireStepUp,
  zValidator('json', BookIndexSchema),
  async (c) => {
    const { chapters } = c.req.valid('json');
    const bookId = c.req.param('id');
    const { indexedAt, chapterCount } = await replaceBookSearchIndex(c.env, bookId, chapters);

    return c.json({ ok: true, data: { bookId, chapterCount, indexedAt } });
  },
);

booksRouter.get('/:id/revisions', adminAuth, handleGetBookRevisions);
booksRouter.get('/:id/validation-reports', adminAuth, handleListRevisionReports);
booksRouter.get('/:id/revisions/:revisionId/validation', adminAuth, handleGetRevisionReport);
booksRouter.get(
  '/:id/revisions/:revisionId/validation.json',
  adminAuth,
  handleDownloadRevisionReport,
);
booksRouter.post(
  '/:id/revisions/:revisionId/validation/retry',
  adminAuth,
  requireStepUp,
  handleRetryRevisionValidation,
);
booksRouter.patch(
  '/:id/revisions/:revisionId/accessibility-remediation',
  adminAuth,
  requireStepUp,
  async (c) => handleUpdateRevisionRemediation(c, await c.req.json()),
);

booksRouter.post(
  '/:id/revisions/:revisionId/migrate',
  adminAuth,
  requireStepUp,
  zValidator('json', RevisionMigrateSchema),
  async (c) => handleMigrateBookRevision(c, c.req.valid('json')),
);

booksRouter.patch('/:id', adminAuth, zValidator('json', UpdateBookSchema), async (c) => {
  const bookId = c.req.param('id');
  const body = c.req.valid('json');
  const adminUser = c.get('adminUser');

  const book = await queryFirst<{ id: string }>(
    c.env,
    'SELECT id FROM books WHERE id = ? AND archived_at IS NULL',
    [bookId],
  );

  if (!book) {
    throw new NotFoundError('Book');
  }

  const updates: string[] = [];
  const values: unknown[] = [];

  if (body.title !== undefined) {
    updates.push('title = ?');
    values.push(body.title);
  }
  if (body.authorName !== undefined) {
    updates.push('author_name = ?');
    values.push(body.authorName);
  }
  if (body.description !== undefined) {
    updates.push('description = ?');
    values.push(body.description);
  }
  if (body.visibility !== undefined) {
    updates.push('visibility = ?');
    values.push(body.visibility);
  }
  if (body.language !== undefined) {
    updates.push('language = ?');
    values.push(body.language);
  }

  if (updates.length === 0) {
    throw new AppError('No fields to update', 'NO_CHANGES', 400);
  }

  updates.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(bookId);

  await execute(
    c.env,
    `UPDATE books SET ${updates.join(', ')} WHERE id = ?`,
    values as (string | number | null)[],
  );

  // Invalidate edge cache so the catalog reflects the updated metadata
  await bumpCacheVersion(c.env);

  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: bookId,
      action: 'updated',
      actorEmail: adminUser.email,
      payload: body,
    },
    c.executionCtx,
  );

  return c.json({ ok: true });
});

// ADR-234 sensitive-action "book deletion": archives a book (soft-delete).
// Issue #1707: archival preserves all child rows and R2 objects for a bounded
// recovery window. Permanent erasure is a separate, explicit action.
booksRouter.delete('/:id', adminAuth, requireStepUp, async (c) => {
  const bookId = c.req.param('id');
  const adminUser = c.get('adminUser');

  const book = await queryFirst<{ id: string }>(
    c.env,
    'SELECT id FROM books WHERE id = ? AND archived_at IS NULL',
    [bookId],
  );

  if (!book) {
    throw new NotFoundError('Book');
  }

  // Issue #1707: soft-delete only. Child rows and R2 objects are preserved
  // so the book can be restored within the recovery window. Permanent
  // erasure requires the separate /permanent endpoint below.
  await execute(c.env, "UPDATE books SET archived_at = datetime('now') WHERE id = ?", [bookId]);

  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: bookId,
      action: 'archived',
      actorEmail: adminUser.email,
      payload: { recoverable: true },
    },
    c.executionCtx,
  );

  return c.json({ ok: true, data: { archived: true, recoverable: true } });
});

// Issue #1707: restore an archived book within the recovery window.
// Revalidates that the book exists and is currently archived.
booksRouter.post('/:id/restore', adminAuth, requireStepUp, async (c) => {
  const bookId = c.req.param('id');
  const adminUser = c.get('adminUser');

  const book = await queryFirst<{ id: string; archived_at: string | null }>(
    c.env,
    'SELECT id, archived_at FROM books WHERE id = ?',
    [bookId],
  );

  if (!book) {
    throw new NotFoundError('Book');
  }
  if (!book.archived_at) {
    return c.json({ ok: true, data: { restored: false, reason: 'not-archived' } });
  }

  await execute(c.env, 'UPDATE books SET archived_at = NULL WHERE id = ?', [bookId]);

  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: bookId,
      action: 'restored',
      actorEmail: adminUser.email,
      payload: { previousArchivedAt: book.archived_at },
    },
    c.executionCtx,
  );

  return c.json({ ok: true, data: { restored: true } });
});

// Issue #1707: permanent erasure — irreversible. Requires explicit step-up
// and a separate endpoint from archival. Cascades to R2 objects and all
// child rows. Only reachable after the book is already archived.
booksRouter.delete('/:id/permanent', adminAuth, requireStepUp, async (c) => {
  const bookId = c.req.param('id');
  const adminUser = c.get('adminUser');

  const book = await queryFirst<{ id: string; archived_at: string | null }>(
    c.env,
    'SELECT id, archived_at FROM books WHERE id = ?',
    [bookId],
  );

  if (!book) {
    throw new NotFoundError('Book');
  }
  if (!book.archived_at) {
    throw new AppError(
      'Book must be archived before permanent deletion',
      'BOOK_NOT_ARCHIVED',
      409,
    );
  }

  // --- Cascade cleanup: delete R2 objects and all child DB rows ---
  const files = await queryAll<{ storage_key: string }>(
    c.env,
    'SELECT storage_key FROM book_files WHERE book_id = ?',
    [bookId],
  );
  const r2Ctx = createRequestContext(c.req.raw);
  const r2DeletePromises = files.map((f) =>
    c.env.BOOKS_BUCKET.delete(f.storage_key).catch((err: unknown) => {
      logRequestError(r2Ctx, err, {
        event: 'book.delete.r2_failure',
        bookId,
        storageKey: f.storage_key,
      });
    }),
  );
  const cascadeStatements = [
    { sql: 'DELETE FROM reading_insights WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM reading_progress WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM bookmarks WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM highlights WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM comments WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM reader_sessions WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM book_access_grants WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM book_files WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM book_manuscript_drafts WHERE book_id = ?', args: [bookId] },
    { sql: 'DELETE FROM books WHERE id = ?', args: [bookId] },
  ];

  c.executionCtx.waitUntil(Promise.all(r2DeletePromises));
  await transaction(c.env, cascadeStatements);

  await logAudit(
    c.env,
    {
      entityType: 'book',
      entityId: bookId,
      action: 'permanently_deleted',
      actorEmail: adminUser.email,
      payload: { r2Objects: files.length, irreversible: true },
    },
    c.executionCtx,
  );

  return c.json({ ok: true, data: { permanentlyDeleted: true, r2ObjectsDeleted: files.length } });
});
