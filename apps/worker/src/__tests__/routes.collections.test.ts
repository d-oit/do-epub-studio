import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  makeEnv,
  makePassThroughContext,
  mockQueryFirst,
  mockQueryAll,
  mockExecute,
  mockRequireAuth,
} from './fixtures';
import { app } from '../app';

// Issue #1692: unit tests for the reader-managed collections routes.
// Authorization matrix (Tier 1 — permission flow):
// - ownership is enforced per handler via ownCollectionOr404 and returns 404
//   (never 403) so users cannot probe other readers' collections;
// - adding a book requires an active, allowed, unrevoked, unexpired grant;
// - unauthenticated callers get 401 from readerAuth.

const READER = 'reader@example.com';
const BOOK_ID = '123e4567-e89b-42d3-a456-426614174000';

const ownRow = {
  id: 'c1',
  user_email: READER,
  name: 'Favorites',
  description: null,
  sort_order: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  item_count: 0,
};

function req(path: string, init?: RequestInit) {
  return new Request(`http://localhost/api/collections${path}`, {
    headers: { Authorization: 'Bearer valid', ...init?.headers },
    ...init,
  });
}

function jsonReq(path: string, method: string, body: unknown) {
  return req(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Collections Routes', () => {
  const env = makeEnv();

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ email: READER });
    mockExecute.mockResolvedValue({ meta: { changes: 1 } });
  });

  describe('auth gate', () => {
    it('returns 401 when unauthenticated', async () => {
      mockRequireAuth.mockResolvedValue(null);
      const res = await app.fetch(req(''), env, makePassThroughContext());
      expect(res.status).toBe(401);
    });
  });

  describe('GET /api/collections', () => {
    it('lists the caller collections with item counts', async () => {
      mockQueryAll.mockResolvedValue([{ ...ownRow, item_count: 2 }]);
      const res = await app.fetch(req(''), env, makePassThroughContext());
      expect(res.status).toBe(200);
      const body = await res.json<{ ok: boolean; data: Array<Record<string, unknown>> }>();
      expect(body.ok).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]?.itemCount).toBe(2);
      expect(body.data[0]?.name).toBe('Favorites');
    });
  });

  describe('POST /api/collections', () => {
    it('creates a collection with 201', async () => {
      const res = await app.fetch(
        jsonReq('', 'POST', { name: 'Favorites' }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(201);
      expect(mockExecute).toHaveBeenCalledOnce();
      const body = await res.json<{ ok: boolean; data: { name: string; itemCount: number } }>();
      expect(body.data.name).toBe('Favorites');
      expect(body.data.itemCount).toBe(0);
    });

    it('rejects an empty name with 400', async () => {
      const res = await app.fetch(jsonReq('', 'POST', { name: '' }), env, makePassThroughContext());
      expect(res.status).toBe(400);
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /api/collections/:id', () => {
    it('updates the caller own collection', async () => {
      mockQueryFirst.mockResolvedValue(ownRow);
      const res = await app.fetch(
        jsonReq('/c1', 'PATCH', { name: 'Renamed' }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
      expect(mockExecute).toHaveBeenCalledOnce();
    });

    it('returns 404 (not 403) for another reader collection', async () => {
      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(
        jsonReq('/c1', 'PATCH', { name: 'Renamed' }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(404);
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /api/collections/:id', () => {
    it('deletes the caller own collection', async () => {
      mockQueryFirst.mockResolvedValue(ownRow);
      const res = await app.fetch(req('/c1', { method: 'DELETE' }), env, makePassThroughContext());
      expect(res.status).toBe(200);
      expect(mockExecute).toHaveBeenCalledOnce();
    });

    it('returns 404 for another reader collection', async () => {
      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(req('/c1', { method: 'DELETE' }), env, makePassThroughContext());
      expect(res.status).toBe(404);
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/collections/:id/items', () => {
    it('lists items for the caller own collection', async () => {
      mockQueryFirst.mockResolvedValue(ownRow);
      mockQueryAll.mockResolvedValue([
        {
          book_id: BOOK_ID,
          title: 'Book 1',
          author_name: 'Author',
          cover_image_url: null,
          sort_order: 0,
          added_at: '2026-01-01T00:00:00.000Z',
        },
      ]);
      const res = await app.fetch(req('/c1/items'), env, makePassThroughContext());
      expect(res.status).toBe(200);
      const body = await res.json<{ ok: boolean; data: Array<{ bookId: string }> }>();
      expect(body.data).toHaveLength(1);
      expect(body.data[0]?.bookId).toBe(BOOK_ID);
    });

    it('returns 404 for another reader collection', async () => {
      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(req('/c1/items'), env, makePassThroughContext());
      expect(res.status).toBe(404);
      expect(mockQueryAll).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/collections/:id/items', () => {
    it('adds a book when an active grant exists', async () => {
      mockQueryFirst
        .mockResolvedValueOnce(ownRow) // ownership check
        .mockResolvedValueOnce({ book_id: BOOK_ID }); // grant check
      const res = await app.fetch(
        jsonReq('/c1/items', 'POST', { bookId: BOOK_ID }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(201);
      expect(mockExecute).toHaveBeenCalledOnce();
    });

    it('returns 403 when the caller has no active grant for the book', async () => {
      mockQueryFirst
        .mockResolvedValueOnce(ownRow) // ownership check passes
        .mockResolvedValueOnce(null); // grant check finds nothing
      const res = await app.fetch(
        jsonReq('/c1/items', 'POST', { bookId: BOOK_ID }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(403);
      expect(mockExecute).not.toHaveBeenCalled();
    });

    it('returns 404 for another reader collection before any grant check', async () => {
      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(
        jsonReq('/c1/items', 'POST', { bookId: BOOK_ID }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(404);
      expect(mockQueryFirst).toHaveBeenCalledTimes(1);
      expect(mockExecute).not.toHaveBeenCalled();
    });

    it('rejects a non-uuid bookId with 400', async () => {
      const res = await app.fetch(
        jsonReq('/c1/items', 'POST', { bookId: 'not-a-uuid' }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(400);
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /api/collections/:id/items/:bookId', () => {
    it('removes a book from the caller own collection', async () => {
      mockQueryFirst.mockResolvedValue(ownRow);
      const res = await app.fetch(
        req(`/c1/items/${BOOK_ID}`, { method: 'DELETE' }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(200);
      expect(mockExecute).toHaveBeenCalledOnce();
    });

    it('returns 404 for another reader collection', async () => {
      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(
        req(`/c1/items/${BOOK_ID}`, { method: 'DELETE' }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(404);
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });
});
