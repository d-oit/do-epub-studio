import { describe, it, expect, vi, beforeEach } from 'vitest';
import './fixtures';
import {
  makeEnv,
  makePassThroughContext,
  mockQueryAll,
  mockQueryFirst,
  mockExecute,
  mockRequireAuth,
} from './fixtures';
import { app } from '../app';
import { assertBookAccess } from '../lib/tenant-isolation';
import type { AuthContext } from '../auth/middleware';

vi.mock('../lib/tenant-isolation', () => ({
  parseLocatorRow: vi.fn(),
  assertBookAccess: vi.fn(),
}));

const mockAssertBookAccess = assertBookAccess as ReturnType<typeof vi.fn>;

const mockAuthContext: AuthContext = {
  email: 'user@example.com',
  bookId: '123e4567-e89b-12d3-a456-426614174000',
  sessionId: 'session-1',
  capabilities: {
    canRead: true,
    canComment: true,
    canHighlight: true,
    canBookmark: true,
    canDownloadOffline: true,
    canExportNotes: true,
    canManageAccess: false,
    canAuthor: false,
  },
};

describe('insightsRouter', () => {
  const env = makeEnv();

  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertBookAccess.mockResolvedValue(null);
  });

  it('GET /api/books/:bookId/insights returns empty summary', async () => {
    mockRequireAuth.mockResolvedValue(mockAuthContext);
    mockQueryAll.mockResolvedValue([]);

    const res = await app.fetch(
      new Request('http://localhost/api/books/123e4567-e89b-12d3-a456-426614174000/insights', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Hono Response.json() returns unknown
    const body = (await res.json()) as {
      ok: boolean;
      data: { totalActiveMinutes: number; totalActivePages: number };
    };
    expect(body.ok).toBe(true);
    expect(body.data.totalActiveMinutes).toBe(0);
    expect(body.data.totalActivePages).toBe(0);
  });

  it('POST /api/books/:bookId/insights/sync accepts valid payload', async () => {
    mockRequireAuth.mockResolvedValue(mockAuthContext);
    mockExecute.mockResolvedValue({});

    const res = await app.fetch(
      new Request('http://localhost/api/books/123e4567-e89b-12d3-a456-426614174000/insights/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({
          bookId: '123e4567-e89b-12d3-a456-426614174000',
          buckets: [{ date: '2026-06-19', activeMinutes: 15, activePages: 10 }],
        }),
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Hono Response.json() returns unknown
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it('DELETE /api/books/insights/sync erases only this reader rows on confirmation', async () => {
    mockRequireAuth.mockResolvedValue(mockAuthContext);
    vi.mocked(mockQueryFirst).mockResolvedValue({ total: 3 });
    mockExecute.mockResolvedValue({ rows: [] });

    const res = await app.fetch(
      new Request('http://localhost/api/books/insights/sync', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({ confirm: true }),
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Hono Response.json() returns unknown
    const body = (await res.json()) as { ok: boolean; data: { deleted: number } };
    expect(body).toEqual({ ok: true, data: { deleted: 3 } });
    const eraseCall = mockExecute.mock.calls.find((call) =>
      String(call[1]).includes('DELETE FROM reading_insights'),
    );
    expect(eraseCall).toBeDefined();
    expect(eraseCall?.[2]).toEqual([mockAuthContext.email]);
  });

  it('DELETE /api/books/insights/sync refuses without explicit confirmation', async () => {
    mockRequireAuth.mockResolvedValue(mockAuthContext);

    const res = await app.fetch(
      new Request('http://localhost/api/books/insights/sync', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({ confirm: false }),
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(400);
    expect(mockExecute).not.toHaveBeenCalled();
  });
});
