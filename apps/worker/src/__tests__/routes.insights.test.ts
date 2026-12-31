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
    mockQueryFirst.mockResolvedValue(null);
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
      data: {
        totalActiveMinutes: number;
        totalActivePages: number;
        currentStreakDays: number;
        longestStreakDays: number;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.totalActiveMinutes).toBe(0);
    expect(body.data.totalActivePages).toBe(0);
    expect(body.data.currentStreakDays).toBe(0);
    expect(body.data.longestStreakDays).toBe(0);
  });

  it('GET /api/books/:bookId/insights computes streaks from full history (>30 days)', async () => {
    mockRequireAuth.mockResolvedValue(mockAuthContext);
    mockQueryFirst.mockResolvedValue({ totalMinutes: 450, totalPages: 300 });

    // Simulate 45 contiguous days of history — the old LIMIT 30 would truncate this.
    const today = new Date();
    const dates: { bucket_date: string }[] = [];
    for (let i = 0; i < 45; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      dates.push({ bucket_date: d.toISOString().slice(0, 10) });
    }

    // First queryAll call: distinct dates for streak computation.
    // Second queryAll call: recent activity (last 7 days).
    mockQueryAll.mockResolvedValueOnce(dates).mockResolvedValueOnce(
      dates.slice(0, 7).map((d) => ({
        bucket_date: d.bucket_date,
        active_minutes: 10,
        active_pages: 5,
      })),
    );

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
      data: {
        totalActiveMinutes: number;
        totalActivePages: number;
        currentStreakDays: number;
        longestStreakDays: number;
        recentActivity: { date: string }[];
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.totalActiveMinutes).toBe(450);
    expect(body.data.totalActivePages).toBe(300);
    // 45 contiguous days ending today → current streak = 45, longest = 45.
    expect(body.data.currentStreakDays).toBe(45);
    expect(body.data.longestStreakDays).toBe(45);
    expect(body.data.recentActivity).toHaveLength(7);
  });

  it('GET /api/books/:bookId/insights computes longest streak with gaps', async () => {
    mockRequireAuth.mockResolvedValue(mockAuthContext);
    mockQueryFirst.mockResolvedValue({ totalMinutes: 100, totalPages: 50 });

    const today = new Date();
    const dates: { bucket_date: string }[] = [];
    // 5-day streak ending today
    for (let i = 0; i < 5; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      dates.push({ bucket_date: d.toISOString().slice(0, 10) });
    }
    // Gap of 3 days, then a 10-day streak (the longest)
    for (let i = 8; i < 18; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      dates.push({ bucket_date: d.toISOString().slice(0, 10) });
    }

    mockQueryAll.mockResolvedValueOnce(dates).mockResolvedValueOnce([]);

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
      data: { currentStreakDays: number; longestStreakDays: number };
    };
    // Current streak: 5 days (ending today). Longest: 10 days (the earlier run).
    expect(body.data.currentStreakDays).toBe(5);
    expect(body.data.longestStreakDays).toBe(10);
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
