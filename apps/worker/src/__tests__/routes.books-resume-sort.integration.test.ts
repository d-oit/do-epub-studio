import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import * as authMiddleware from '../auth/middleware';
import { booksRouter } from '../routes/books';

// Local ExecutionContext stub: importing ./fixtures would register its
// top-level vi.mock calls (db/client, auth) in this test file's registry and
// break the real-SQL assertions below.
function makePassThroughContext(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
    abort: () => {},
    props: {},
    exports: {},
  } as unknown as ExecutionContext;
}

// Issue #1658: worker integration fixture for the opt-in resume sort. Runs the
// real route + real migrations over an in-memory SQLite so the ORDER BY
// semantics (unfinished first, progress recency, stable ties, grant filters)
// are verified against an actual query engine, not SQL string matching.

const MIGRATIONS_DIR = resolve(import.meta.dirname, '../../../../packages/schema/migrations');

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;

const READER = 'reader-one@example.com';
const OTHER = 'reader-two@example.com';

let currentTestAuth: AuthContext | null = null;
vi.spyOn(authMiddleware, 'requireAuth').mockImplementation(() => Promise.resolve(currentTestAuth));

let db: DatabaseSync;
let env: Env;
let app: Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>;

function makeSqliteEnv(database: DatabaseSync): Env {
  const prepare = (sql: string) => {
    const statement = database.prepare(sql);
    return {
      bind: (...args: SqlValue[]) => ({
        all: () => {
          try {
            const results = statement.all(...args) as SqlRow[];
            return { results };
          } catch {
            const result = statement.run(...args);
            return { results: [], meta: { changes: Number(result.changes) } };
          }
        },
        run: () => {
          const result = statement.run(...args);
          return { meta: { changes: Number(result.changes) } };
        },
      }),
    };
  };
  const batch = async (statements: { run: () => unknown }[]) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const results: unknown[] = [];
      for (const statement of statements) results.push(await statement.run());
      database.exec('COMMIT');
      return results;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };
  return { DB: { prepare, batch } } as unknown as Env;
}

function insertBook(input: {
  id: string;
  createdAt: string;
  archived?: boolean;
  grant?: { email?: string; revoked?: boolean; expiresAt?: string | null };
  progress?: { email?: string; percent: number; updatedAt: string };
}) {
  db.prepare(
    `INSERT INTO books (id, slug, title, author_name, language, visibility, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, 'Test Author', 'en', 'private', ?, ?, ?)`,
  ).run(
    input.id,
    `slug-${input.id}`,
    `Title ${input.id}`,
    input.createdAt,
    input.createdAt,
    input.archived ? input.createdAt : null,
  );
  const grant = input.grant ?? {};
  db.prepare(
    `INSERT INTO book_access_grants (id, book_id, email, mode, allowed, expires_at, created_at, updated_at, revoked_at)
     VALUES (?, ?, ?, 'private', 1, ?, ?, ?, ?)`,
  ).run(
    `grant-${input.id}`,
    input.id,
    grant.email ?? READER,
    grant.expiresAt === undefined ? null : grant.expiresAt,
    input.createdAt,
    input.createdAt,
    grant.revoked ? input.createdAt : null,
  );
  if (input.progress) {
    db.prepare(
      `INSERT INTO reading_progress (id, book_id, user_email, locator_json, progress_percent, updated_at)
       VALUES (?, ?, ?, '{}', ?, ?)`,
    ).run(
      `progress-${input.id}`,
      input.id,
      input.progress.email ?? READER,
      input.progress.percent,
      input.progress.updatedAt,
    );
  }
}

/** Monotonic creation timestamps: 54 newer titles in March, older ones in January. */
function newBookCreatedAt(i: number): string {
  return `2026-03-01 00:00:${String(i).padStart(2, '0')}`;
}

beforeAll(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    db.exec(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
  }
  env = makeSqliteEnv(db);

  app = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();
  app.route('/api/books', booksRouter);

  currentTestAuth = {
    sessionId: 'session-1',
    bookId: 'book-1',
    email: READER,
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

  // 54 newer untouched titles (the page-filling crowd from the issue report).
  for (let i = 1; i <= 54; i += 1) {
    insertBook({ id: `new-${String(i).padStart(2, '0')}`, createdAt: newBookCreatedAt(i) });
  }
  // The older title read yesterday: created long ago, unfinished, recently updated.
  insertBook({
    id: 'old-in-progress',
    createdAt: '2026-01-01 00:00:00',
    progress: { percent: 45, updatedAt: '2026-03-02 12:00:00' },
  });
  // Two unfinished books sharing the SAME progress timestamp as the old title.
  insertBook({
    id: 'tie-a',
    createdAt: '2026-01-02 00:00:00',
    progress: { percent: 10, updatedAt: '2026-03-02 12:00:00' },
  });
  insertBook({
    id: 'tie-b',
    createdAt: '2026-01-03 00:00:00',
    progress: { percent: 70, updatedAt: '2026-03-02 12:00:00' },
  });
  // Two unfinished books sharing BOTH the progress timestamp and the creation
  // timestamp, so only the final `b.id DESC` key can order them. Inserted in
  // ascending id order: a regression dropping the id key falls back to
  // insertion order and fails the tiebreak assertion below.
  insertBook({
    id: 'id-tie-a',
    createdAt: '2026-01-10 00:00:00',
    progress: { percent: 30, updatedAt: '2026-03-02 12:00:00' },
  });
  insertBook({
    id: 'id-tie-b',
    createdAt: '2026-01-10 00:00:00',
    progress: { percent: 60, updatedAt: '2026-03-02 12:00:00' },
  });
  // An unfinished book updated earlier than the tie trio.
  insertBook({
    id: 'old-stale-progress',
    createdAt: '2026-01-04 00:00:00',
    progress: { percent: 20, updatedAt: '2026-02-01 08:00:00' },
  });
  // Completed book: ranks after every unfinished book.
  insertBook({
    id: 'old-completed',
    createdAt: '2026-01-05 00:00:00',
    progress: { percent: 100, updatedAt: '2026-03-01 09:00:00' },
  });
  // Progress belonging to someone else must not mark this book in progress.
  insertBook({
    id: 'other-reader-progress',
    createdAt: '2026-01-06 00:00:00',
    progress: { email: OTHER, percent: 80, updatedAt: '2026-03-02 06:00:00' },
  });
  // Revoked grant: excluded entirely.
  insertBook({ id: 'revoked', createdAt: '2026-01-07 00:00:00', grant: { revoked: true } });
  // Expired grant: excluded entirely.
  insertBook({
    id: 'expired',
    createdAt: '2026-01-08 00:00:00',
    grant: { expiresAt: '2000-01-01 00:00:00' },
  });
  // Archived book: excluded entirely.
  insertBook({ id: 'archived', createdAt: '2026-01-09 00:00:00', archived: true });
});

afterAll(() => {
  db.close();
});

async function fetchBooks(query: string) {
  const res = await app.fetch(
    new Request(`http://localhost/api/books${query}`),
    env,
    makePassThroughContext(),
  );
  interface BooksBody {
    ok: boolean;
    data?: {
      items: Array<{ id: string; progressPercent: number }>;
      total: number;
      hasMore: boolean;
    };
  }
  return { status: res.status, body: await res.json<BooksBody>() };
}

describe('GET /api/books resume sort (issue #1658)', () => {
  it('rejects unknown sort values', async () => {
    const { status } = await fetchBooks('?sort=popular');
    expect(status).toBe(400);
  });

  it('preserves the default creation-time order for existing callers', async () => {
    const { status, body } = await fetchBooks('?limit=50&offset=0');
    expect(status).toBe(200);
    const items = body.data?.items ?? [];
    // Newest creation first; the old in-progress title is NOT on page one.
    expect(items[0]?.id).toBe('new-54');
    expect(items.some((item) => item.id === 'old-in-progress')).toBe(false);
    // Excluded rows never appear and never count.
    expect(body.data?.total).toBe(62);
    expect(items.some((item) => ['revoked', 'expired', 'archived'].includes(item.id))).toBe(false);
  });

  it('ranks unfinished books first by latest progress update on page one', async () => {
    // limit=100 (the schema max) so every eligible row is visible at once.
    const { status, body } = await fetchBooks('?limit=100&offset=0&sort=resume');
    expect(status).toBe(200);
    const ids = (body.data?.items ?? []).map((item) => item.id);
    // Exact full order: the unfinished group leads by latest progress update
    // (the id-tie pair shares both timestamps and falls through to book id,
    // the tie trio shares one timestamp and falls through to creation time),
    // then every other book keeps its default creation-time order.
    expect(ids).toEqual([
      'id-tie-b',
      'id-tie-a',
      'tie-b',
      'tie-a',
      'old-in-progress',
      'old-stale-progress',
      ...Array.from({ length: 54 }, (_, i) => `new-${String(54 - i).padStart(2, '0')}`),
      'other-reader-progress',
      'old-completed',
    ]);
    // The older in-progress title surfaces before the Load-more boundary,
    // ahead of all 54 newer untouched titles.
    expect(ids.indexOf('old-in-progress')).toBeLessThan(ids.indexOf('new-54'));
    // Someone else's progress does not leak into this reader's ordering.
    const otherRow = (body.data?.items ?? []).find((item) => item.id === 'other-reader-progress');
    expect(otherRow?.progressPercent).toBe(0);
  });

  it('breaks progress-update ties by creation time then book id', async () => {
    const { body } = await fetchBooks('?limit=50&offset=0&sort=resume');
    const ids = (body.data?.items ?? []).map((item) => item.id);
    // tie-b, tie-a and old-in-progress share updated_at; the later-created
    // book ranks first, so the creation-time tiebreak is visible here.
    expect(ids.indexOf('tie-b')).toBeLessThan(ids.indexOf('tie-a'));
    expect(ids.indexOf('tie-a')).toBeLessThan(ids.indexOf('old-in-progress'));
    // id-tie-a and id-tie-b share updated_at AND created_at, so only the
    // final `b.id DESC` key can order them; they were inserted in ascending
    // id order, so a dropped id key (insertion-order fallback) fails here.
    expect(ids.indexOf('id-tie-b')).toBeLessThan(ids.indexOf('id-tie-a'));
    // The id-tie pair shares the trio's updated_at but was created later, so
    // creation time still ranks it ahead of the trio.
    expect(ids.indexOf('id-tie-a')).toBeLessThan(ids.indexOf('tie-b'));
  });

  it('pages over unchanged data with no gaps or duplicate ids', async () => {
    const seen: string[] = [];
    let offset = 0;
    for (let page = 0; page < 3; page += 1) {
      const { status, body } = await fetchBooks(`?limit=25&offset=${offset}&sort=resume`);
      expect(status).toBe(200);
      const items = body.data?.items ?? [];
      seen.push(...items.map((item) => item.id));
      offset += items.length;
      if (!body.data?.hasMore) break;
    }
    expect(seen).toHaveLength(62);
    expect(new Set(seen).size).toBe(62);
    // Every grant-eligible book appears exactly once across the pages.
    expect(seen.sort()).toEqual(
      [
        ...Array.from({ length: 54 }, (_, i) => `new-${String(i + 1).padStart(2, '0')}`),
        'old-in-progress',
        'tie-a',
        'tie-b',
        'id-tie-a',
        'id-tie-b',
        'old-stale-progress',
        'old-completed',
        'other-reader-progress',
      ].sort(),
    );
  });

  it('keeps the default order stable across pages as well', async () => {
    const first = await fetchBooks('?limit=25&offset=0');
    const second = await fetchBooks('?limit=25&offset=25');
    const ids = [
      ...(first.body.data?.items ?? []).map((item) => item.id),
      ...(second.body.data?.items ?? []).map((item) => item.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe('new-54');
  });

  it('recomputes the order per request when progress changes between pages', async () => {
    // Documented refresh behavior (issue #1658): the order is computed per
    // request, so a progress update between two page requests can move a row
    // across the page boundary. Clients treat appended pages as a fresh
    // snapshot, not a stable continuation.
    db.prepare(
      `UPDATE reading_progress SET progress_percent = 50, updated_at = '2026-03-03 00:00:00'
       WHERE id = 'progress-old-completed'`,
    ).run();
    try {
      const { status, body } = await fetchBooks('?limit=100&offset=0&sort=resume');
      expect(status).toBe(200);
      const ids = (body.data?.items ?? []).map((item) => item.id);
      // The newly unfinished book jumps ahead of every other unfinished book.
      expect(ids[0]).toBe('old-completed');
      expect(ids).toHaveLength(62);
      expect(new Set(ids).size).toBe(62);
    } finally {
      db.prepare(
        `UPDATE reading_progress SET progress_percent = 100, updated_at = '2026-03-01 09:00:00'
         WHERE id = 'progress-old-completed'`,
      ).run();
    }
  });
});
