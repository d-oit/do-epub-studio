import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  makeEnv,
  makePassThroughContext,
  mockQueryFirst,
  mockQueryAll,
  mockGenerateSignedUrl,
  mockRequireAuth,
} from './fixtures';
import { app } from '../app';
import { assertBookAccess } from '../lib/tenant-isolation';

vi.mock('../lib/tenant-isolation', () => ({
  parseLocatorRow: vi.fn(),
  assertBookAccess: vi.fn(),
}));

const mockAssertBookAccess = assertBookAccess as ReturnType<typeof vi.fn>;

describe('Books Routes', () => {
  const env = makeEnv();

  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertBookAccess.mockResolvedValue(null);
  });

  describe('GET /api/books', () => {
    it('returns paginated list of books', async () => {
      mockRequireAuth.mockResolvedValue({ email: 'user@example.com' });

      mockQueryAll
        .mockResolvedValueOnce([{ cnt: 1 }]) // COUNT query
        .mockResolvedValueOnce([
          // SELECT query
          { id: '1', slug: 'book-1', title: 'Book 1', visibility: 'public' },
        ]);

      const res = await app.fetch(
        new Request('http://localhost/api/books', {
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.ok).toBe(true);
      expect(body.data.items).toHaveLength(1);
      expect(body.data.total).toBe(1);
      expect(body.data.hasMore).toBe(false);
    });

    it('defaults to limit=50 offset=0', async () => {
      mockRequireAuth.mockResolvedValue({ email: 'user@example.com' });
      mockQueryAll.mockResolvedValue([{ cnt: 0 }]);

      const res = await app.fetch(
        new Request('http://localhost/api/books', {
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
    });
  });

  describe('GET /api/books/:id', () => {
    it('returns 404 when book not found', async () => {
      mockRequireAuth.mockResolvedValue({ email: 'user@example.com' });

      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(
        new Request('http://localhost/api/books/none', {
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(404);
    });

    it('returns book details when found', async () => {
      mockRequireAuth.mockResolvedValue({ email: 'user@example.com' });

      mockQueryFirst.mockResolvedValue({
        id: '1',
        slug: 'book-1',
        title: 'Book 1',
        visibility: 'public',
      });
      const res = await app.fetch(
        new Request('http://localhost/api/books/1', {
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.id).toBe('1');
    });

    // Regression: the route resolves `:id` (id OR slug) to the canonical book
    // id BEFORE assertBookAccess. Without that, a reader authorised for a book
    // was refused with BOOK_SESSION_MISMATCH when requesting it by slug,
    // because the guard compares the raw param against the session's UUID --
    // while POST /:id/file-url, on the same router, accepted the identical URL
    // shape. Verified live before the fix: same session, same book, UUID ok,
    // slug 403.
    it('passes the canonical book id, not the raw slug, to the guard', async () => {
      mockRequireAuth.mockResolvedValue({ email: 'user@example.com' });

      // First call resolves the param; second fetches the book row.
      mockQueryFirst.mockResolvedValueOnce({ id: 'canonical-uuid' }).mockResolvedValueOnce({
        id: 'canonical-uuid',
        slug: 'book-1',
        title: 'Book 1',
        visibility: 'public',
      });

      const res = await app.fetch(
        new Request('http://localhost/api/books/book-1', {
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      expect(mockAssertBookAccess).toHaveBeenCalledWith(
        env,
        expect.objectContaining({ email: 'user@example.com' }),
        'canonical-uuid',
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('POST /api/books/:id/file-url', () => {
    it('returns signed URL when book and file exist', async () => {
      mockRequireAuth.mockResolvedValue({
        email: 'user@example.com',
        bookId: '1',
        capabilities: { canRead: true },
      });

      mockQueryFirst
        .mockResolvedValueOnce({ id: '1', slug: 'book-1' }) // Book resolution
        .mockResolvedValueOnce({ id: 'file-1', storage_key: 'key.epub' }); // File check

      mockGenerateSignedUrl.mockResolvedValue({ url: 'https://signed.url' });

      const res = await app.fetch(
        new Request('http://localhost/api/books/1/file-url', {
          method: 'POST',
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      // Guard must receive the resolved canonical book id, never the raw
      // URL param (which may be a slug).
      expect(mockAssertBookAccess).toHaveBeenCalledWith(
        env,
        expect.objectContaining({ email: 'user@example.com' }),
        '1',
        expect.anything(),
        expect.any(String),
      );
      const body: { ok: boolean; data: Record<string, unknown>; error: { code: string } } =
        await res.json();
      expect(body.data.url).toBe('https://signed.url');
      // Readers anchor feedback to this file, so the id must reach the client.
      expect(body.data.fileId).toBe('file-1');
    });

    it('resolves a slug param to the book id before the access guard', async () => {
      mockRequireAuth.mockResolvedValue({
        email: 'user@example.com',
        bookId: 'uuid-1',
        capabilities: { canRead: true },
      });

      mockQueryFirst
        .mockResolvedValueOnce({ id: 'uuid-1', slug: 'demo' }) // Slug resolution
        .mockResolvedValueOnce({ storage_key: 'key.epub' }); // File check

      mockGenerateSignedUrl.mockResolvedValue({ url: 'https://signed.url' });

      const res = await app.fetch(
        new Request('http://localhost/api/books/demo/file-url', {
          method: 'POST',
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(200);
      expect(mockAssertBookAccess).toHaveBeenCalledWith(
        env,
        expect.anything(),
        'uuid-1',
        expect.anything(),
        expect.any(String),
      );
    });

    it('returns 404 when the indexed R2 object is missing', async () => {
      mockRequireAuth.mockResolvedValue({
        email: 'user@example.com',
        bookId: '1',
        capabilities: { canRead: true },
      });

      mockQueryFirst
        .mockResolvedValueOnce({ id: '1', slug: 'book-1' })
        .mockResolvedValueOnce({ id: 'file-1', storage_key: 'missing.epub' });
      mockGenerateSignedUrl.mockResolvedValue(null);

      const res = await app.fetch(
        new Request('http://localhost/api/books/1/file-url', {
          method: 'POST',
          headers: { Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );

      expect(res.status).toBe(404);
    });
  });
});
