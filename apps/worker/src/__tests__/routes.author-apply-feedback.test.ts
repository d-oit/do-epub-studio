import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../lib/env';
import {
  makeAuthContext,
  makeEnv,
  makePassThroughContext,
  mockExecute,
  mockLogAudit,
  mockQueryFirst,
  mockRequireAdminAuth,
  mockRequireAuth,
  mockTransaction,
} from './fixtures';
import { app } from '../app';

const DRAFT_PUBLICATION = {
  title: 'The Test Book',
  creators: ['Ada'],
  language: 'en',
  chapters: [
    { id: 'ch1', title: 'Chapter One', order: 0, contentHtml: '<p>Welcome to the book.</p>' },
    { id: 'ch2', title: 'Chapter Two', order: 1, contentHtml: '<p>Nothing here.</p>' },
  ],
};

function draftRow(draftVersion = 3) {
  return { publication_json: JSON.stringify(DRAFT_PUBLICATION), draft_version: draftVersion };
}

function feedbackRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
    book_id: 'book-1',
    kind: 'suggestion',
    status: 'accepted',
    chapter_ref: 'chapters/ch1.xhtml',
    prefix: null,
    selected_text: 'Welcome to the book.',
    body: 'Use a comma.',
    proposed_text: 'Welcome, to the book.',
    ...overrides,
  };
}

describe('Author apply-feedback endpoints', () => {
  let env: Env;

  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryFirst.mockReset();
    mockQueryFirst.mockResolvedValue(null);
    mockRequireAuth.mockReset();
    mockExecute.mockReset();
    mockTransaction.mockReset();
    mockTransaction.mockResolvedValue([]);
    env = makeEnv();
    mockRequireAdminAuth.mockResolvedValue({
      ok: true,
      context: {
        userId: 'admin-user-1',
        email: 'author@example.com',
        globalRole: 'admin',
        token: 'valid-token',
      },
    });
  });

  const preview = (body: Record<string, unknown>) =>
    app.fetch(
      new Request('http://localhost/api/author/books/book-1/apply-feedback/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify(body),
      }),
      env,
      makePassThroughContext(),
    );

  const apply = (body: Record<string, unknown>) =>
    app.fetch(
      new Request('http://localhost/api/author/books/book-1/apply-feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify(body),
      }),
      env,
      makePassThroughContext(),
    );

  describe('POST /apply-feedback/preview', () => {
    it('resolves an accepted suggestion exactly', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' }) // book
        .mockResolvedValueOnce(draftRow(3)) // draft
        .mockResolvedValueOnce(feedbackRow()); // feedback row

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      if (res.status !== 200) {
        throw new Error(`PREVIEW_PROBE ${res.status} ${await res.text()}`);
      }
      const json = await res.json<{
        data: {
          draftVersion: number;
          items: {
            feedbackId: string;
            kind: string;
            status: string;
            chapterTitle: string | null;
            beforeText: string | null;
            afterText: string | null;
            note: string | null;
          }[];
        };
      }>();
      expect(json.data.draftVersion).toBe(3);
      expect(json.data.items).toHaveLength(1);
      expect(json.data.items[0]).toEqual({
        feedbackId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
        kind: 'suggestion',
        status: 'exact',
        chapterId: 'ch1',
        chapterTitle: 'Chapter One',
        beforeText: 'Welcome to the book.',
        afterText: 'Welcome, to the book.',
        note: null,
      });
      expect(mockExecute).not.toHaveBeenCalled();
    });
    it('returns a conflict when the preview version is stale', async () => {
      mockQueryFirst.mockResolvedValueOnce({ id: 'book-1' }).mockResolvedValueOnce(draftRow(4));

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      expect(res.status).toBe(409);
      const json = await res.json<{ error: { code: string; currentVersion: number } }>();
      expect(json.error.code).toBe('CONCURRENCY_CONFLICT');
      expect(json.error.currentVersion).toBe(4);
      expect(mockQueryFirst).toHaveBeenCalledTimes(2);
    });

    it('resolves a fuzzy match when the excerpt has a typo', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(feedbackRow({ selected_text: 'Welcom to the book' }));

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      const json = await res.json<{ data: { items: { status: string }[] } }>();
      expect(json.data.items[0]?.status).toBe('fuzzy');
    });

    it('falls back to the whole chapter when the text is absent from the target chapter', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(
          feedbackRow({ selected_text: 'missing passage entirely', proposed_text: 'Replacement' }),
        );

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      const json = await res.json<{
        data: { items: { status: string; beforeText: string | null }[] };
      }>();
      expect(json.data.items[0]?.status).toBe('chapter-fallback');
      expect(json.data.items[0]?.beforeText).toBe('Welcome to the book.');
    });

    it('reports unresolvable when no chapter matches and text is nowhere', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(
          feedbackRow({ chapter_ref: 'chapters/other.xhtml', selected_text: 'zzqxvjwmklp' }),
        );

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      const json = await res.json<{
        data: { items: { status: string; chapterId: string | null; beforeText: string | null }[] };
      }>();
      expect(json.data.items[0]?.status).toBe('unresolvable');
      expect(json.data.items[0]?.chapterId).toBeNull();
      expect(json.data.items[0]?.beforeText).toBeNull();
    });

    it('marks a suggestion that lacks editorial acceptance as not-accepted', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(feedbackRow({ status: 'open' }));

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      const json = await res.json<{ data: { items: { status: string }[] } }>();
      expect(json.data.items[0]?.status).toBe('not-accepted');
    });

    it('returns comment items with the body as note and no afterText', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(
          feedbackRow({ kind: 'comment', status: 'open', proposed_text: null }),
        );

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      const json = await res.json<{
        data: { items: { status: string; afterText: string | null; note: string | null }[] };
      }>();
      expect(json.data.items[0]?.status).toBe('not-accepted');
      expect(json.data.items[0]?.afterText).toBeNull();
      expect(json.data.items[0]?.note).toBe('Use a comma.');
    });

    it('does not mutate anything', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(feedbackRow());

      const res = await preview({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      expect(res.status).toBe(200);
      expect(mockExecute).not.toHaveBeenCalled();
      const writes = mockQueryFirst.mock.calls.map((call) => String(call[1]));
      expect(writes.some((sql) => sql.startsWith('UPDATE'))).toBe(false);
      expect(writes.some((sql) => sql.startsWith('INSERT'))).toBe(false);
    });
  });

  describe('POST /apply-feedback', () => {
    it('applies an accepted suggestion atomically with provenance and resolution', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow(3))
        .mockResolvedValueOnce(feedbackRow());
      mockTransaction.mockResolvedValueOnce([
        { results: [{ draft_version: 4, updated_at: '2026-12-05T00:00:00Z' }] },
        { results: [] },
        { results: [] },
      ]);

      const res = await apply({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      expect(res.status).toBe(200);
      const json = await res.json<{
        data: {
          draftVersion: number;
          applied: { feedbackId: string; status: string; chapterId: string | null }[];
          skipped: { feedbackId: string; reason: string }[];
          publication: {
            chapters: { id: string; contentHtml: string }[];
            feedbackProvenance: { feedbackId: string; chapterId: string; kind: string }[];
          };
        };
      }>();
      expect(json.data.draftVersion).toBe(4);
      expect(json.data.applied).toEqual([
        { feedbackId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', status: 'exact', chapterId: 'ch1' },
      ]);
      expect(json.data.skipped).toEqual([]);
      expect(json.data.publication.chapters[0]?.contentHtml).toBe('<p>Welcome, to the book.</p>');
      expect(json.data.publication.chapters[1]?.contentHtml).toBe('<p>Nothing here.</p>');
      expect(json.data.publication.feedbackProvenance).toEqual([
        {
          feedbackId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          chapterId: 'ch1',
          appliedAt: expect.any(String),
          kind: 'suggestion',
        },
      ]);

      const statements = mockTransaction.mock.calls[0]?.[1] as { sql: string; args: unknown[] }[];
      expect(statements).toHaveLength(3);
      expect(statements[0]?.sql).toContain('UPDATE book_manuscript_drafts');
      expect(statements[0]?.args[0]).toContain('Welcome, to the book.');
      expect(statements[0]?.args[1]).toBe(4);
      expect(statements[0]?.args[4]).toBe(3);
      expect(String(statements[0]?.args[5])).toContain('"expectedStatus":"accepted"');
      expect(statements[1]?.sql).toContain('INSERT INTO feedback_events');
      expect(statements[2]?.sql).toContain("SET status = 'resolved'");
      expect(mockExecute).not.toHaveBeenCalled();
      expect(mockLogAudit).toHaveBeenCalledWith(
        env,
        expect.objectContaining({
          entityType: 'editorial-feedback',
          entityId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          action: 'applied',
          actorEmail: 'author@example.com',
        }),
        expect.anything(),
      );
    });
    it('composes same-chapter suggestions and escapes proposed markup as text', async () => {
      const secondId = 'f47ac10b-58cc-4372-a567-0e02b2c3d480';
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow(3))
        .mockResolvedValueOnce(
          feedbackRow({ selected_text: 'Welcome', proposed_text: '<script>alert(1)</script>' }),
        )
        .mockResolvedValueOnce(
          feedbackRow({ id: secondId, selected_text: 'book', proposed_text: 'novel' }),
        );
      mockTransaction.mockResolvedValueOnce([
        { results: [{ draft_version: 4, updated_at: '2026-12-05T00:00:00Z' }] },
        { results: [] },
        { results: [] },
      ]);

      const res = await apply({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479', secondId],
        expectedVersion: 3,
      });
      expect(res.status).toBe(200);
      const json = await res.json<{
        data: { publication: { chapters: { contentHtml: string }[] } };
      }>();
      const content = json.data.publication.chapters[0]?.contentHtml ?? '';
      expect(content).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(content).toContain('novel');
      expect(content).not.toContain('<script>');
    });

    it('does not apply comments or add comment provenance', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(
          feedbackRow({ kind: 'comment', status: 'open', proposed_text: null }),
        );

      const res = await apply({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      expect(res.status).toBe(200);
      const json = await res.json<{
        data: {
          draftVersion: number;
          applied: unknown[];
          skipped: { feedbackId: string; reason: string }[];
          publication: {
            chapters: { contentHtml: string }[];
            feedbackProvenance?: unknown[];
          };
        };
      }>();
      expect(json.data.draftVersion).toBe(3);
      expect(json.data.applied).toEqual([]);
      expect(json.data.skipped).toEqual([
        { feedbackId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', reason: 'not-accepted' },
      ]);
      expect(json.data.publication.chapters[0]?.contentHtml).toBe('<p>Welcome to the book.</p>');
      expect(json.data.publication.feedbackProvenance).toBeUndefined();
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('returns 409 when the draft version conflicts', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow(3))
        .mockResolvedValueOnce(feedbackRow())
        .mockResolvedValueOnce(draftRow(5));
      mockTransaction.mockResolvedValueOnce([{ results: [] }]);

      const res = await apply({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      expect(res.status).toBe(409);
      const json = await res.json<{
        ok: boolean;
        error: { code: string; currentVersion: number };
      }>();
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe('CONCURRENCY_CONFLICT');
      expect(json.error.currentVersion).toBe(5);
    });

    it('rejects more than 50 feedback ids', async () => {
      const ids = Array.from(
        { length: 51 },
        (_, index) => `f47ac10b-58cc-4372-a567-${String(index).padStart(12, '0')}`,
      );
      const res = await apply({ feedbackIds: ids, expectedVersion: 3 });
      expect(res.status).toBe(400);
      expect(mockQueryFirst).not.toHaveBeenCalled();
    });

    it('skips suggestions that are not accepted without mutating the draft', async () => {
      mockQueryFirst
        .mockResolvedValueOnce({ id: 'book-1' })
        .mockResolvedValueOnce(draftRow())
        .mockResolvedValueOnce(feedbackRow({ status: 'open' }));

      const res = await apply({
        feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
        expectedVersion: 3,
      });
      expect(res.status).toBe(200);
      const json = await res.json<{
        data: {
          draftVersion: number;
          applied: unknown[];
          skipped: { feedbackId: string; reason: string }[];
          publication: { feedbackProvenance?: unknown[] };
        };
      }>();
      expect(json.data.draftVersion).toBe(3);
      expect(json.data.applied).toEqual([]);
      expect(json.data.skipped).toEqual([
        { feedbackId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', reason: 'not-accepted' },
      ]);
      expect(json.data.publication.feedbackProvenance).toBeUndefined();
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockLogAudit).not.toHaveBeenCalled();
    });

    it('denies an author session scoped to a different book', async () => {
      mockRequireAdminAuth.mockResolvedValueOnce({
        ok: false,
        status: 401,
        error: 'Invalid admin session',
      });
      const auth = makeAuthContext({ bookId: 'book-2' });
      auth.capabilities.canAuthor = true;
      mockRequireAuth.mockResolvedValueOnce(auth);

      const res = await app.fetch(
        new Request('http://localhost/api/author/books/book-1/apply-feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer author-token' },
          body: JSON.stringify({
            feedbackIds: ['f47ac10b-58cc-4372-a567-0e02b2c3d479'],
            expectedVersion: 3,
          }),
        }),
        env,
        makePassThroughContext(),
      );
      expect(res.status).toBe(403);
      expect(mockQueryFirst).not.toHaveBeenCalled();
    });
  });
});
