import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  makeEnv,
  makeAuthContext,
  makePassThroughContext,
  mockQueryAll,
  mockRequireAuth,
} from './fixtures';
import { app } from '../app';
import { assertBookAccess } from '../lib/tenant-isolation';

vi.mock('../lib/tenant-isolation', () => ({
  parseLocatorRow: vi.fn(),
  assertBookAccess: vi.fn(),
}));

const mockAssertBookAccess = assertBookAccess as Mock;

const env = makeEnv();

const GLOSSARY_ROW = {
  id: 'ref-gloss-1',
  book_id: 'book-1',
  kind: 'glossary_term',
  title: 'Warp threshold',
  content: 'The minimum field gradient a drive must sustain before translation.',
  attribution: 'Creator notes',
  source_url: null,
  origin: 'creator',
  verified: 1,
  revision: 2,
  created_by: 'creator@example.com',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-02-01T00:00:00Z',
};

const READER_AUTH = () => makeAuthContext({ email: 'reader@example.com' });

describe('GET /api/books/:bookId/glossary (GOAP-1434)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertBookAccess.mockResolvedValue(null);
  });

  it('returns 401 when unauthenticated', async () => {
    mockRequireAuth.mockResolvedValue(null);
    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/glossary'),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(401);
  });

  it('returns 403 when the reader has no grant for the book', async () => {
    mockRequireAuth.mockResolvedValue(READER_AUTH());
    mockAssertBookAccess.mockResolvedValue({
      ok: false,
      response: Response.json(
        { ok: false, error: { code: 'BOOK_SESSION_MISMATCH' } },
        { status: 403 },
      ),
    });
    const res = await app.fetch(
      new Request('http://localhost/api/books/book-9/glossary', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(403);
  });

  it('lists only verified glossary terms and omits provenance fields', async () => {
    mockRequireAuth.mockResolvedValue(READER_AUTH());
    mockQueryAll.mockResolvedValueOnce([GLOSSARY_ROW]);

    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/glossary', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(200);
    const payload: { data: Record<string, unknown>[] } = await res.json();
    expect(payload.data).toHaveLength(1);
    expect(payload.data[0]).toEqual({
      id: 'ref-gloss-1',
      title: 'Warp threshold',
      content: 'The minimum field gradient a drive must sustain before translation.',
      attribution: 'Creator notes',
      updatedAt: '2026-02-01T00:00:00Z',
    });
    expect(payload.data[0]).not.toHaveProperty('sourceUrl');
    expect(payload.data[0]).not.toHaveProperty('createdBy');
    expect(payload.data[0]).not.toHaveProperty('verified');
  });

  it('filters to kind=glossary_term AND verified=1 in SQL', async () => {
    mockRequireAuth.mockResolvedValue(READER_AUTH());
    mockQueryAll.mockResolvedValueOnce([]);

    await app.fetch(
      new Request('http://localhost/api/books/book-1/glossary', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(mockQueryAll).toHaveBeenCalledTimes(1);
    // db/client wrappers take (env, sql, params) — drop the env slot.
    const [sql, args] = (mockQueryAll.mock.calls[0] as unknown[]).slice(1) as [string, unknown[]];
    expect(sql).toContain("kind = 'glossary_term'");
    expect(sql).toContain('verified = 1');
    expect(args[0]).toBe('book-1');
  });

  it('passes an escaped LIKE term filter', async () => {
    mockRequireAuth.mockResolvedValue(READER_AUTH());
    mockQueryAll.mockResolvedValueOnce([]);

    await app.fetch(
      new Request('http://localhost/api/books/book-1/glossary?term=war%25p_50', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    const [sql, args] = (mockQueryAll.mock.calls[0] as unknown[]).slice(1) as [string, unknown[]];
    expect(sql).toContain('LIKE ? ESCAPE');
    expect(sql).toContain('title_normalized LIKE');
    expect(sql).toContain('title_normalized IS NULL AND lower(title) LIKE');
    expect(args).toContain('%war\\%p\\_50%');
  });

  it('normalizes a Unicode term before matching', async () => {
    mockRequireAuth.mockResolvedValue(READER_AUTH());
    mockQueryAll.mockResolvedValueOnce([]);

    await app.fetch(
      new Request('http://localhost/api/books/book-1/glossary?term=%C3%9Cberblick', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    const [, args] = (mockQueryAll.mock.calls[0] as unknown[]).slice(1) as [string, unknown[]];
    expect(args).toContain('%überblick%');
  });

  it('rejects over-limit queries (400)', async () => {
    mockRequireAuth.mockResolvedValue(READER_AUTH());
    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/glossary?limit=201', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(400);
    expect(mockQueryAll).not.toHaveBeenCalled();
  });
});
