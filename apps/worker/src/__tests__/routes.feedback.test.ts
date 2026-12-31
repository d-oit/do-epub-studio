import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  makeEnv,
  makeAuthContext,
  makePassThroughContext,
  mockQueryFirst,
  mockQueryAll,
  mockExecute,
  mockRequireAuth,
  mockGetGrantByBookAndSession,
  mockComputeCapabilities,
} from './fixtures';
import { app } from '../app';
import { assertBookAccess } from '../lib/tenant-isolation';

vi.mock('../lib/tenant-isolation', () => ({
  parseLocatorRow: vi.fn(),
  assertBookAccess: vi.fn(),
}));

const mockAssertBookAccess = assertBookAccess as Mock;

const env = makeEnv();

const FEEDBACK_BODY = {
  kind: 'suggestion',
  category: 'grammar',
  body: 'Consider a comma here.',
  proposedText: 'Consider, a comma here.',
  anchor: { selectedText: 'Consider a comma here.' },
  mutationId: '11111111-1111-4111-8111-111111111111',
};

function postFeedback(overrides: Record<string, unknown> = {}) {
  return app.fetch(
    new Request('http://localhost/api/books/book-1/feedback', {
      method: 'POST',
      body: JSON.stringify({ ...FEEDBACK_BODY, ...overrides }),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
    }),
    env,
    makePassThroughContext(),
  );
}

describe('Editorial Feedback Routes (reader)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertBookAccess.mockResolvedValue(null);
  });

  it('creates private feedback for a contributor (201)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce(null); // no existing mutation
    mockQueryFirst.mockResolvedValueOnce({
      // re-read after insert
      id: 'fb-1',
      book_id: 'book-1',
      kind: 'suggestion',
      category: 'grammar',
      body: FEEDBACK_BODY.body,
      proposed_text: FEEDBACK_BODY.proposedText,
      book_file_id: null,
      source_sha256: null,
      chapter_ref: null,
      cfi: null,
      selected_text: 'Consider a comma here.',
      prefix: null,
      suffix: null,
      submitter_email: 'user@example.com',
      status: 'open',
      created_at: 'now',
      updated_at: 'now',
    });

    const res = await postFeedback();
    expect(res.status).toBe(201);
    const payload: { data: Record<string, unknown> } = await res.json();
    expect(payload.data.status).toBe('open');
    expect(payload.data).not.toHaveProperty('submitterEmail');
    // Private channel: insert pins visibility to private for this submitter.
    const insert = mockExecute.mock.calls.find((args) =>
      String(args[1]).includes('INSERT INTO editorial_feedback'),
    );
    expect(insert?.[1]).toMatch(/'private'/);
    expect(insert?.[2]).toContain('user@example.com');
    // Bound values must cover every placeholder: a missing column value fails
    // only at runtime as a 500.
    const placeholders = (String(insert?.[1]).match(/\?/g) ?? []).length;
    expect(insert?.[2]).toHaveLength(placeholders);
  });

  it('rejects submission from a read-only session (403)', async () => {
    mockRequireAuth.mockResolvedValue(
      makeAuthContext({
        capabilities: { ...makeAuthContext().capabilities, canComment: false },
      }),
    );

    const res = await postFeedback();
    expect(res.status).toBe(403);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('replays the same mutationId to the existing item (no duplicate)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce({
      // existing mutation row
      id: 'fb-1',
      book_id: 'book-1',
      kind: 'comment',
      category: 'general',
      body: 'x',
      proposed_text: null,
      book_file_id: null,
      source_sha256: null,
      chapter_ref: null,
      cfi: null,
      selected_text: 'x',
      prefix: null,
      suffix: null,
      submitter_email: 'user@example.com',
      status: 'open',
      created_at: 'now',
      updated_at: 'now',
    });
    mockQueryAll.mockResolvedValueOnce([]); // replies

    const res = await postFeedback({ kind: 'comment', proposedText: undefined });
    expect(res.status).toBe(200);
    const inserts = mockExecute.mock.calls.filter((args) =>
      String(args[1]).includes('INSERT INTO editorial_feedback'),
    );
    expect(inserts).toHaveLength(0);
  });

  it('rejects a replay bound to another book or submitter (403)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce({
      id: 'fb-9',
      book_id: 'book-2',
      submitter_email: 'other@example.com',
      status: 'open',
    });

    const res = await postFeedback();
    expect(res.status).toBe(403);
  });

  it('accepts a TEXT book-file id (the seeded demo format)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce(null); // no existing mutation
    mockQueryFirst.mockResolvedValueOnce({ book_id: 'book-1', sha256: 'abc' }); // same-book file
    mockQueryFirst.mockResolvedValueOnce({
      // re-read after insert
      id: 'fb-file',
      book_id: 'book-1',
      kind: 'comment',
      category: 'general',
      body: 'anchored',
      proposed_text: null,
      book_file_id: 'demo-sample-book-1-467949f8766b05033e22c034',
      source_sha256: 'abc',
      chapter_ref: 'next.xhtml',
      cfi: null,
      selected_text: 'x',
      prefix: null,
      suffix: null,
      submitter_email: 'user@example.com',
      status: 'open',
      created_at: 'now',
      updated_at: 'now',
    });

    const res = await postFeedback({
      anchor: { selectedText: 'x', bookFileId: 'demo-sample-book-1-467949f8766b05033e22c034' },
    });

    expect(res.status).toBe(201);
  });

  it('rejects an anchor file from another book (400)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce(null); // no existing mutation
    mockQueryFirst.mockResolvedValueOnce({ book_id: 'book-2', sha256: 'abc' }); // file row

    const res = await postFeedback({
      anchor: { selectedText: 'x', bookFileId: '22222222-2222-4222-8222-222222222222' },
    });
    expect(res.status).toBe(400);
  });

  it('rejects a suggestion without proposedText (400)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());

    const res = await postFeedback({ proposedText: undefined });
    expect(res.status).toBe(400);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('lists only the caller’s own items, with their replies', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryAll.mockResolvedValueOnce([
      { id: 'fb-1', book_id: 'book-1', submitter_email: 'user@example.com', status: 'accepted' },
    ]);
    mockQueryAll.mockResolvedValueOnce([
      {
        id: 'reply-1',
        feedback_id: 'fb-1',
        author_email: 'creator@example.com',
        author_role: 'creator',
        body: 'Accepted.',
        created_at: 'now',
      },
    ]);

    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/feedback', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(200);
    const sql = String(mockQueryAll.mock.calls[0]?.[1]);
    expect(sql).toMatch(/submitter_email = \?/);
    expect(mockQueryAll.mock.calls[0]?.[2]).toContain('user@example.com');
    // The reader list renders replies inline, so the creator's answer must
    // travel with the list rather than waiting for a detail fetch.
    const payload: { data: Array<{ replies: Array<{ body: string }>; replyCount: number }> } =
      await res.json();
    expect(payload.data[0]?.replies.map((r) => r.body)).toEqual(['Accepted.']);
    expect(payload.data[0]?.replyCount).toBe(1);
  });

  it('pins the book’s reference revisions at submit, so a later edit is detectable', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce(null); // no existing mutation
    mockQueryAll.mockResolvedValue([{ id: 'ref-1', revision: 3 }]); // current references
    mockQueryFirst.mockResolvedValueOnce({
      // re-read after insert
      id: 'fb-1',
      book_id: 'book-1',
      kind: 'suggestion',
      category: 'grammar',
      body: FEEDBACK_BODY.body,
      proposed_text: FEEDBACK_BODY.proposedText,
      book_file_id: null,
      source_sha256: null,
      chapter_ref: null,
      cfi: null,
      selected_text: 'Consider a comma here.',
      prefix: null,
      suffix: null,
      reference_revisions: JSON.stringify({ 'ref-1': 3 }),
      submitter_email: 'user@example.com',
      status: 'open',
      created_at: 'now',
      updated_at: 'now',
    });

    const res = await postFeedback();
    expect(res.status).toBe(201);

    // The reader cannot read the book's references, so the server records what
    // the evidence set was when the submission was accepted.
    const insert = mockExecute.mock.calls.find((args) =>
      String(args[1]).includes('INSERT INTO editorial_feedback'),
    );
    expect(insert?.[2]).toContain('{"ref-1":3}');

    const payload: { data: Record<string, unknown> } = await res.json();
    expect(payload.data.referenceRevisions).toEqual({ 'ref-1': 3 });
    expect(payload.data.referencesDrifted).toBe(false);
    expect(payload.data.anchorState).toBe('unresolved');
  });

  it('flags an item whose pinned reference was edited since submission', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryAll.mockImplementation(((_env: unknown, sql: string) => {
      if (String(sql).includes('FROM book_references'))
        return Promise.resolve([{ id: 'ref-1', revision: 4 }]);
      if (String(sql).includes('FROM feedback_replies')) return Promise.resolve([]);
      return Promise.resolve([
        {
          id: 'fb-1',
          book_id: 'book-1',
          submitter_email: 'user@example.com',
          status: 'open',
          kind: 'suggestion',
          category: 'grammar',
          body: 'x',
          proposed_text: null,
          book_file_id: null,
          source_sha256: null,
          chapter_ref: null,
          cfi: null,
          selected_text: 'x',
          prefix: null,
          suffix: null,
          reference_revisions: JSON.stringify({ 'ref-1': 2 }),
          created_at: 'now',
          updated_at: 'now',
        },
      ]);
    }) as never);

    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/feedback', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(200);

    const payload: {
      data: Array<{ referencesDrifted: boolean; referenceRevisions: Record<string, number> }>;
    } = await res.json();
    expect(payload.data[0]?.referenceRevisions).toEqual({ 'ref-1': 2 });
    expect(payload.data[0]?.referencesDrifted).toBe(true);
  });

  it('returns 404 (not 403) for another reader’s item', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce(null); // no own row

    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/feedback/fb-9', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(404);
  });

  it('withdraws an own item (withdrawn is terminal for creators to touch)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce({
      // own row
      id: 'fb-1',
      book_id: 'book-1',
      submitter_email: 'user@example.com',
      status: 'open',
    });
    mockQueryFirst.mockResolvedValueOnce({
      // re-read
      id: 'fb-1',
      book_id: 'book-1',
      kind: 'comment',
      category: 'general',
      body: 'x',
      proposed_text: null,
      book_file_id: null,
      source_sha256: null,
      chapter_ref: null,
      cfi: null,
      selected_text: 'x',
      prefix: null,
      suffix: null,
      submitter_email: 'user@example.com',
      status: 'withdrawn',
      created_at: 'now',
      updated_at: 'now',
    });
    mockQueryAll.mockResolvedValueOnce([]);

    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/feedback/fb-1/withdraw', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(200);
    const payload: { data: { status: string } } = await res.json();
    expect(payload.data.status).toBe('withdrawn');
  });

  it('refuses replies on withdrawn items (422)', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext());
    mockQueryFirst.mockResolvedValueOnce({
      id: 'fb-1',
      book_id: 'book-1',
      submitter_email: 'user@example.com',
      status: 'withdrawn',
    });

    const res = await app.fetch(
      new Request('http://localhost/api/books/book-1/feedback/fb-1/replies', {
        method: 'POST',
        body: JSON.stringify({ body: 'follow-up' }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(422);
  });

  it('re-resolves cross-book capability on replay-shaped requests', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthContext({ bookId: 'other-book' }));
    mockGetGrantByBookAndSession.mockResolvedValue({ id: 'grant-9' });
    mockComputeCapabilities.mockReturnValue({ canComment: false });

    const res = await postFeedback();
    expect(res.status).toBe(403);
    expect(mockGetGrantByBookAndSession).toHaveBeenCalledWith(
      expect.anything(),
      'book-1',
      'user@example.com',
    );
  });

  describe('PATCH /books/:bookId/feedback/bulk', () => {
    const ID_1 = '11111111-1111-4111-8111-111111111111';
    const ID_2 = '22222222-2222-4222-8222-222222222222';

    function patchBulk(body: Record<string, unknown>) {
      return app.fetch(
        new Request('http://localhost/api/books/book-1/feedback/bulk', {
          method: 'PATCH',
          body: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        }),
        env,
        makePassThroughContext(),
      );
    }

    it('bulk-withdraws own items and records a feedback_events row per update', async () => {
      mockRequireAuth.mockResolvedValue(makeAuthContext());
      mockQueryFirst.mockResolvedValueOnce({ id: ID_1, status: 'open' });
      mockQueryFirst.mockResolvedValueOnce({ id: ID_2, status: 'declined' });

      const res = await patchBulk({ feedbackIds: [ID_1, ID_2], status: 'withdrawn' });
      expect(res.status).toBe(200);
      const payload: {
        data: { results: { id: string; ok: boolean }[]; succeeded: number; failed: number };
      } = await res.json();
      expect(payload.data.results).toEqual([
        { id: ID_1, ok: true },
        { id: ID_2, ok: true },
      ]);
      expect(payload.data.succeeded).toBe(2);
      expect(payload.data.failed).toBe(0);

      const writes = mockExecute.mock.calls.map((args) => String(args[1]));
      expect(writes.filter((sql) => sql.includes('UPDATE editorial_feedback'))).toHaveLength(2);
      // Same event shape as the single-item withdraw handler: one row per
      // updated item, actor = caller, event = the new status.
      const events = mockExecute.mock.calls.filter((args) =>
        String(args[1]).includes('INSERT INTO feedback_events'),
      );
      expect(events).toHaveLength(2);
      expect(events.map((args) => args[2])).toEqual([
        [expect.any(String), ID_1, 'user@example.com', 'withdrawn', expect.any(String)],
        [expect.any(String), ID_2, 'user@example.com', 'withdrawn', expect.any(String)],
      ]);
    });

    it('rejects creator disposition statuses at the boundary (400, no writes)', async () => {
      mockRequireAuth.mockResolvedValue(makeAuthContext());
      for (const status of ['accepted', 'declined', 'resolved', 'open']) {
        const res = await patchBulk({ feedbackIds: [ID_1], status });
        expect(res.status).toBe(400);
      }
      expect(mockExecute).not.toHaveBeenCalled();
      expect(mockQueryFirst).not.toHaveBeenCalled();
    });

    it('reports not_found per item without leaking existence', async () => {
      mockRequireAuth.mockResolvedValue(makeAuthContext());
      mockQueryFirst.mockResolvedValueOnce(null); // ownership query finds nothing

      const res = await patchBulk({ feedbackIds: [ID_1], status: 'withdrawn' });
      expect(res.status).toBe(200);
      const payload: {
        data: { results: { id: string; ok: boolean; error?: string }[]; succeeded: number };
      } = await res.json();
      expect(payload.data.results).toEqual([{ id: ID_1, ok: false, error: 'not_found' }]);
      expect(payload.data.succeeded).toBe(0);
      const writes = mockExecute.mock.calls.map((args) => String(args[1]));
      expect(writes.some((sql) => sql.includes('UPDATE editorial_feedback'))).toBe(false);
      expect(writes.some((sql) => sql.includes('INSERT INTO feedback_events'))).toBe(false);
    });

    it('treats already-withdrawn items as ok without a duplicate event row', async () => {
      mockRequireAuth.mockResolvedValue(makeAuthContext());
      mockQueryFirst.mockResolvedValueOnce({ id: ID_1, status: 'withdrawn' });

      const res = await patchBulk({ feedbackIds: [ID_1], status: 'withdrawn' });
      expect(res.status).toBe(200);
      const payload: { data: { results: { id: string; ok: boolean }[] } } = await res.json();
      expect(payload.data.results).toEqual([{ id: ID_1, ok: true }]);
      const writes = mockExecute.mock.calls.map((args) => String(args[1]));
      expect(writes.some((sql) => sql.includes('UPDATE editorial_feedback'))).toBe(false);
      expect(writes.some((sql) => sql.includes('INSERT INTO feedback_events'))).toBe(false);
    });
  });
});
