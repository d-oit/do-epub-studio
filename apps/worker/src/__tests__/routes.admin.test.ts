import { describe, it, expect, vi, beforeEach } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  makeEnv,
  makePassThroughContext,
  mockQueryAll,
  mockQueryFirst,
  mockExecute,
  mockTransaction,
  mockCreateGrant,
  mockCreateAdminSession,
  mockRevokeAdminSession,
  mockRequireAdminAuth,
  mockStepUpAssured,
} from './fixtures';
import { app } from '../app';

describe('Admin Routes', () => {
  const env = makeEnv();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mockAdminAuth = () =>
    mockRequireAdminAuth.mockResolvedValue({
      ok: true,
      context: { userId: 'admin-1', email: 'admin@example.com', globalRole: 'admin' },
    });

  describe('POST /api/admin/login', () => {
    it('returns success on valid credentials', async () => {
      mockCreateAdminSession.mockResolvedValue({
        ok: true,
        token: 'admin-token',
        user: { id: 'admin-1', email: 'admin@example.com', role: 'admin' },
        status: 200,
      });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ email: 'admin@example.com', password: 'password' }),
          headers: { 'Content-Type': 'application/json' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.token).toBe('admin-token');
    });

    it('returns 401 on invalid credentials', async () => {
      mockCreateAdminSession.mockResolvedValue({
        ok: false,
        error: 'Invalid credentials',
        status: 401,
      });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ email: 'admin@example.com', password: 'wrong' }),
          headers: { 'Content-Type': 'application/json' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(401);
    });

    it('returns mfaRequired with no token for an MFA-enrolled admin (ADR-234)', async () => {
      mockCreateAdminSession.mockResolvedValue({
        ok: true,
        mfaRequired: true,
        user: { id: 'admin-1', email: 'admin@example.com', role: 'admin' },
      });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ email: 'admin@example.com', password: 'password' }),
          headers: { 'Content-Type': 'application/json' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: {
        ok: boolean;
        data: { mfaRequired?: boolean; token?: string; loginTicket?: string };
      } = await res.json();
      expect(body.data.mfaRequired).toBe(true);
      // Factor-1 (password) proof: a single-use login ticket is issued so the
      // later /login/mfa/* passkey ceremony can never mint a session alone.
      expect(body.data.loginTicket).toEqual(expect.any(String));
      expect(body.data.token).toBeUndefined();
    });
  });

  describe('POST /api/admin/logout', () => {
    it('returns success', async () => {
      mockRevokeAdminSession.mockResolvedValue(undefined);
      const res = await app.fetch(
        new Request('http://localhost/api/admin/logout', {
          method: 'POST',
          headers: { Authorization: 'Bearer token' },
        }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
    });
  });

  describe('POST /api/admin/books', () => {
    it('creates book and returns success', async () => {
      mockAdminAuth();

      mockExecute.mockResolvedValue({ rows: [] });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books', {
          method: 'POST',
          body: JSON.stringify({
            title: 'New Book',
            slug: 'new-book',
          }),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(201);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.ok).toBe(true);
    });

    it('rejects a duplicate slug with 409 instead of an internal error', async () => {
      mockAdminAuth();
      mockQueryFirst.mockResolvedValueOnce({ id: 'existing-book' });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books', {
          method: 'POST',
          body: JSON.stringify({ title: 'New Book', slug: 'new-book' }),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(409);
      const body: { error: { code: string; message: string } } = await res.json();
      expect(body.error.code).toBe('CONFLICT');
      expect(body.error.message).toContain('new-book');
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/admin/books', () => {
    it('lists active books using the admin BookResponse shape', async () => {
      mockAdminAuth();
      mockQueryAll.mockResolvedValue([
        {
          id: 'book-1',
          slug: 'demo',
          title: 'Demo Book',
          author_name: 'Demo Author',
          description: null,
          language: 'en',
          visibility: 'private',
          cover_image_url: null,
          published_at: null,
          archived_at: null,
        },
      ]);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books', {
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Array<Record<string, unknown>> } = await res.json();
      expect(body.ok).toBe(true);
      expect(body.data).toEqual([
        {
          id: 'book-1',
          slug: 'demo',
          title: 'Demo Book',
          authorName: 'Demo Author',
          description: null,
          language: 'en',
          visibility: 'private',
          coverImageUrl: null,
          publishedAt: null,
        },
      ]);
      expect(mockQueryAll.mock.calls[0]?.[1] as string).toContain('archived_at IS NULL');
    });

    it('requires an admin session', async () => {
      mockRequireAdminAuth.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books'),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(401);
      expect(mockQueryAll).not.toHaveBeenCalled();
    });
  });

  describe('PUT /api/admin/books/:id/upload', () => {
    it('uploads file to bucket', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', slug: 'book-slug' });

      const epubBuffer = new Uint8Array(
        zipSync({
          mimetype: strToU8('application/epub+zip'),
          'META-INF/container.xml': strToU8(
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
          ),
          'OEBPS/content.opf': strToU8(
            '<?xml version="1.0"?><package version="3.0" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest><spine></spine></package>',
          ),
        }),
      ).buffer;

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/upload', {
          method: 'PUT',
          body: epubBuffer,
          headers: {
            'Content-Type': 'application/epub+zip',
            'Content-Length': String(epubBuffer.byteLength),
            Authorization: 'Bearer admin-token',
          },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.storageKey).toBeDefined();
    });
  });

  describe('POST /api/admin/books/:id/upload-complete', () => {
    it('records file in database', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockTransaction.mockResolvedValue([]);

      mockExecute.mockResolvedValue({ rows: [] });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/upload-complete', {
          method: 'POST',
          body: JSON.stringify({
            storageKey: 'key',
            originalFilename: 'test.epub',
          }),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(201);
    });
  });

  describe('POST /api/admin/books/:id/grants', () => {
    it('creates grant and returns success', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockCreateGrant.mockResolvedValue('grant-1');

      const res = await app.fetch(
        new Request(
          'http://localhost/api/admin/books/36069966-239f-431e-b83c-1d020d575791/grants',
          {
            method: 'POST',
            body: JSON.stringify({
              bookId: '36069966-239f-431e-b83c-1d020d575791',
              email: 'user@example.com',
              mode: 'private',
              commentsAllowed: true,
              offlineAllowed: true,
            }),
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer admin-token',
            },
          },
        ),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(201);
    });
  });

  describe('GET /api/admin/books/:id/grants', () => {
    it('returns list of grants', async () => {
      mockAdminAuth();

      mockQueryAll.mockResolvedValue([
        { id: 'grant-1', email: 'user@example.com', mode: 'private', allowed: 1 },
      ]);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/grants', {
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data).toHaveLength(1);
      // B2 (GOAP-224 W1.4): grants SELECT must be an explicit column list —
      // no `SELECT *`, and the Argon2id `password_hash` must never be fetched
      // into the Worker heap.
      const sql = mockQueryAll.mock.calls[0]?.[1] as string;
      expect(sql).toMatch(/FROM book_access_grants/);
      expect(sql).not.toMatch(/SELECT\s+\*/i);
      expect(sql).not.toContain('password_hash');
    });
  });

  describe('PATCH /api/admin/grants/:id', () => {
    it('updates grant and returns success', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockTransaction.mockResolvedValue(undefined);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/grants/grant-1', {
          method: 'PATCH',
          body: JSON.stringify({ mode: 'public' }),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
    });

    it('revokes active reader_sessions on grant update (TIER-1)', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockTransaction.mockResolvedValue(undefined);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/grants/grant-1', {
          method: 'PATCH',
          body: JSON.stringify({ mode: 'reader_only', commentsAllowed: false }),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      // TIER-1: must use transaction so UPDATE + session-revoke are atomic
      expect(mockTransaction).toHaveBeenCalled();
      const txArgs = mockTransaction.mock.calls[0]?.[1] as Array<{ sql: string }> | undefined;
      expect(txArgs).toBeDefined();
      // Verify the transaction includes both the UPDATE and the session-revocation
      const sqls = (txArgs ?? []).map((s) => s.sql).join('\n');
      expect(sqls).toContain('UPDATE book_access_grants');
      expect(sqls).toContain('UPDATE reader_sessions SET revoked_at');
    });
  });

  describe('POST /api/admin/grants/:id/revoke', () => {
    it('revokes grant and returns success', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockTransaction.mockResolvedValue(undefined);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/grants/grant-1/revoke', {
          method: 'POST',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
    });
  });

  describe('GET /api/admin/audit', () => {
    it('returns audit log entries with filters', async () => {
      mockAdminAuth();

      mockQueryAll
        .mockResolvedValueOnce([{ cnt: 1 }]) // count query
        .mockResolvedValueOnce([{ id: '1', actor_email: 'admin@ex.com', action: 'query' }]); // rows query

      const res = await app.fetch(
        new Request('http://localhost/api/admin/audit?entityType=book&limit=10'),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.entries).toHaveLength(1);
    });

    it('accepts collaboration entity types in the audit filter', async () => {
      mockAdminAuth();

      mockQueryAll
        .mockResolvedValueOnce([{ cnt: 0 }]) // count query
        .mockResolvedValueOnce([]); // rows query

      // The filter enum must cover what the Worker writes, otherwise Wave-2
      // audit entries cannot be queried at all.
      const res = await app.fetch(
        new Request('http://localhost/api/admin/audit?entityType=editorial-feedback&limit=10'),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const rowsCall = mockQueryAll.mock.calls.find((args) =>
        String(args[1]).includes('entity_type = ?'),
      );
      expect(rowsCall?.[2]).toContain('editorial-feedback');
    });

    it('rejects offset > 100_000 at schema validation', async () => {
      mockAdminAuth();

      const res = await app.fetch(
        new Request('http://localhost/api/admin/audit?offset=999999'),
        env,
        makePassThroughContext(),
      );
      // Zod rejects offset > 100_000 with a 400
      expect(res.status).toBe(400);
    });
  });

  describe('DELETE /api/admin/books/:id — soft archive', () => {
    it('archives the book without cascading to child rows or R2 objects', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: null });
      const mockBucketDelete = vi.fn();
      (env as unknown as Record<string, unknown>).BOOKS_BUCKET = {
        ...env.BOOKS_BUCKET,
        delete: mockBucketDelete,
      };

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: { archived: boolean; recoverable: boolean } } =
        await res.json();
      expect(body.data).toEqual({ archived: true, recoverable: true });
      expect(mockExecute).toHaveBeenCalledWith(
        env,
        "UPDATE books SET archived_at = datetime('now') WHERE id = ?",
        ['book-1'],
      );
      expect(mockQueryAll).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockBucketDelete).not.toHaveBeenCalled();
    });

    it('returns 404 when book not found', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue(null);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/nonexistent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/admin/books/:id/restore', () => {
    it('clears archived_at for an archived book', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: '2026-12-01T00:00:00Z' });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/restore', {
          method: 'POST',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: { restored: boolean } } = await res.json();
      expect(body.data.restored).toBe(true);
      expect(mockExecute).toHaveBeenCalledWith(
        env,
        'UPDATE books SET archived_at = NULL WHERE id = ?',
        ['book-1'],
      );
    });

    it('returns restored false when the book is not archived', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: null });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/restore', {
          method: 'POST',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: { restored: boolean; reason: string } } = await res.json();
      expect(body.data).toEqual({ restored: false, reason: 'not-archived' });
      expect(mockExecute).not.toHaveBeenCalled();
    });

    it('returns 404 when the book is missing', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue(null);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/nonexistent/restore', {
          method: 'POST',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /api/admin/books/:id/permanent — cascade delete', () => {
    it('permanently deletes book and cascades to all child tables + R2 objects', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: '2026-12-01T00:00:00Z' });
      const mockBucketDelete = vi.fn().mockResolvedValue(undefined);
      (env as unknown as Record<string, unknown>).BOOKS_BUCKET = {
        ...env.BOOKS_BUCKET,
        delete: mockBucketDelete,
      };

      mockQueryAll.mockResolvedValue([
        { storage_key: 'books/book-1/file-a.epub' },
        { storage_key: 'books/book-1/file-b.epub' },
      ]);
      mockTransaction.mockResolvedValue(undefined);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/permanent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.permanentlyDeleted).toBe(true);
      expect(body.data.r2ObjectsDeleted).toBe(2);

      expect(mockBucketDelete).toHaveBeenCalledTimes(2);
      expect(mockBucketDelete).toHaveBeenCalledWith('books/book-1/file-a.epub');
      expect(mockBucketDelete).toHaveBeenCalledWith('books/book-1/file-b.epub');

      expect(mockTransaction).toHaveBeenCalled();
      const txArgs = mockTransaction.mock.calls[0]?.[1] as Array<{ sql: string }> | undefined;
      expect(txArgs).toBeDefined();
      expect(txArgs).toHaveLength(10);
      const sqls = (txArgs ?? []).map((s) => s.sql).join('\n');
      expect(sqls).toContain('DELETE FROM reading_insights');
      expect(sqls).toContain('DELETE FROM reading_progress');
      expect(sqls).toContain('DELETE FROM bookmarks');
      expect(sqls).toContain('DELETE FROM highlights');
      expect(sqls).toContain('DELETE FROM comments');
      expect(sqls).toContain('DELETE FROM reader_sessions');
      expect(sqls).toContain('DELETE FROM book_access_grants');
      expect(sqls).toContain('DELETE FROM book_files');
      expect(sqls).toContain('DELETE FROM book_manuscript_drafts');
      expect(sqls).toContain('DELETE FROM books');
    });

    it('rejects permanent deletion until the book is archived', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: null });

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/permanent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(409);
      const body: { error: { code: string } } = await res.json();
      expect(body.error.code).toBe('BOOK_NOT_ARCHIVED');
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('returns 404 when book not found', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue(null);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/nonexistent/permanent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(404);
    });

    it('succeeds even when R2 delete fails', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: '2026-12-01T00:00:00Z' });
      const mockBucketDelete = vi.fn().mockRejectedValue(new Error('R2 unavailable'));
      (env as unknown as Record<string, unknown>).BOOKS_BUCKET = {
        ...env.BOOKS_BUCKET,
        delete: mockBucketDelete,
      };

      mockQueryAll.mockResolvedValue([{ storage_key: 'books/book-1/file-a.epub' }]);
      mockTransaction.mockResolvedValue(undefined);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/permanent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.r2ObjectsDeleted).toBe(1);
      expect(mockTransaction).toHaveBeenCalled();
    });

    it('handles book with no files gracefully', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: '2026-12-01T00:00:00Z' });
      const mockBucketDelete = vi.fn();
      (env as unknown as Record<string, unknown>).BOOKS_BUCKET = {
        ...env.BOOKS_BUCKET,
        delete: mockBucketDelete,
      };

      mockQueryAll.mockResolvedValue([]);
      mockTransaction.mockResolvedValue(undefined);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/permanent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.r2ObjectsDeleted).toBe(0);
      expect(mockBucketDelete).not.toHaveBeenCalled();
      expect(mockTransaction).toHaveBeenCalled();
    });

    it('verifies correct argument binding for cascade statements', async () => {
      mockAdminAuth();
      mockStepUpAssured();

      mockQueryFirst.mockResolvedValue({ id: 'book-1', archived_at: '2026-12-01T00:00:00Z' });
      const mockBucketDelete = vi.fn().mockResolvedValue(undefined);
      (env as unknown as Record<string, unknown>).BOOKS_BUCKET = {
        ...env.BOOKS_BUCKET,
        delete: mockBucketDelete,
      };

      mockQueryAll.mockResolvedValue([{ storage_key: 'books/book-1/file-a.epub' }]);
      mockTransaction.mockResolvedValue(undefined);

      await app.fetch(
        new Request('http://localhost/api/admin/books/book-1/permanent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      const txArgs = mockTransaction.mock.calls[0]?.[1] as
        Array<{ sql: string; args: unknown[] }> | undefined;
      expect(txArgs).toBeDefined();

      for (const stmt of txArgs ?? []) {
        if (stmt.sql.startsWith('DELETE FROM')) {
          expect(stmt.args[0]).toBe('book-1');
        }
      }
    });
  });

  describe('GET /api/admin/stats', () => {
    it('returns dashboard statistics', async () => {
      mockAdminAuth();

      // The stats endpoint runs 4 parallel queryFirst calls + 1 queryFirst + 1 queryAll
      mockQueryFirst
        .mockResolvedValueOnce({ cnt: 5 }) // totalBooks
        .mockResolvedValueOnce({ cnt: 12 }) // activeGrants
        .mockResolvedValueOnce({ cnt: 3 }) // activeSessions
        .mockResolvedValueOnce({ cnt: 2 }) // archivedBooks
        .mockResolvedValueOnce({ total_bytes: 10485760 }); // storage (10 MB)

      mockQueryAll.mockResolvedValue([
        { action: 'created', cnt: 4 },
        { action: 'file_uploaded', cnt: 2 },
      ]);

      const res = await app.fetch(
        new Request('http://localhost/api/admin/stats', {
          headers: { Authorization: 'Bearer admin-token' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.ok).toBe(true);
      expect(body.data.totalBooks).toBe(5);
      expect(body.data.activeGrants).toBe(12);
      expect(body.data.activeSessions).toBe(3);
      expect(body.data.archivedBooks).toBe(2);
      expect(body.data.storageBytes).toBe(10485760);
      const recentActivity = body.data.recentActivity as Array<{ action: string; count: number }>;
      expect(recentActivity).toHaveLength(2);
      expect(recentActivity[0]?.action).toBe('created');
      expect(recentActivity[0]?.count).toBe(4);
    });
  });

  describe('GET /api/admin/audit-logs', () => {
    it('returns 404 — redirect removed, frontend calls /audit directly', async () => {
      const res = await app.fetch(
        new Request('http://localhost/api/admin/audit-logs'),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(404);
    });
  });
});
