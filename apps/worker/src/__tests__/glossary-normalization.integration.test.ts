import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { glossaryRouter } from '../routes/reader/glossary';
import { toApiError, isAppError, normalizeTitleKey } from '@do-epub-studio/shared';
import { makePassThroughContext } from './fixtures';

const BATCH_LIMIT = 500;

/**
 * The backfill routine from scripts/backfill-glossary-title-keys.mjs, run
 * through the same SQL it uses (the script's own behavior is pinned by
 * scripts/__tests__/backfill-glossary-title-keys.test.ts, including parity
 * with this normalizer).
 */
function backfillTitleKeys(database: DatabaseSync): number {
  let totalChanged = 0;
  let changed: number;
  do {
    const rows = database
      .prepare(
        `SELECT id, title FROM book_references
         WHERE title_normalized IS NULL AND title IS NOT NULL
         LIMIT ${BATCH_LIMIT}`,
      )
      .all() as SqlRow[];
    changed = rows.length;
    for (const row of rows) {
      database
        .prepare('UPDATE book_references SET title_normalized = ? WHERE id = ?')
        .run(normalizeTitleKey(row.title as string), row.id as string);
    }
    totalChanged += changed;
  } while (changed >= BATCH_LIMIT);
  return totalChanged;
}

vi.mock('../lib/tenant-isolation', () => ({
  assertBookAccess: vi.fn(() => Promise.resolve(null)),
}));

vi.mock('../middleware/auth', () => ({
  readerAuth: vi.fn((_c: unknown, next: () => Promise<void>) => next()),
}));

const MIGRATIONS_DIR = resolve(import.meta.dirname, '../../../../packages/schema/migrations');

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;

let db: DatabaseSync;
let env: Env;
let bookId: string;
let otherBookId: string;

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
  return { DB: { prepare } } as unknown as Env;
}

function makeGlossaryApp() {
  const app = new Hono<{
    Bindings: Env;
    Variables: { auth: AuthContext };
  }>();
  app.onError((err, c) => {
    const apiError = toApiError(err, 'trace-test');
    const status = isAppError(err) ? err.statusCode : 500;
    return c.json({ ok: false, error: apiError } as never, status as 400);
  });
  app.use('*', async (_c, next) => {
    const { readerAuth } = await import('../middleware/auth');
    await readerAuth(_c, next);
  });
  app.route('/api/books', glossaryRouter);
  return app;
}

function insertReference(
  id: string,
  book: string,
  title: string | null,
  content: string,
  verified: number,
): void {
  db.prepare(
    `INSERT INTO book_references
      (id, book_id, kind, title, content, origin, verified, revision, created_by, created_at, updated_at)
     VALUES (?, ?, 'glossary_term', ?, ?, 'creator', ?, 1, 'creator@example.com', datetime('now'), datetime('now'))`,
  ).run(id, book, title, content, verified);
}

async function fetchTerm(term: string, limit = 200, offset = 0): Promise<string[]> {
  const app = makeGlossaryApp();
  const res = await app.fetch(
    new Request(
      `http://localhost/api/books/${bookId}/glossary?term=${encodeURIComponent(term)}&limit=${limit}&offset=${offset}`,
      { headers: { Authorization: 'Bearer valid' } },
    ),
    env,
    makePassThroughContext(),
  );
  expect(res.status).toBe(200);
  const payload = await res.json<{ data: Array<{ id: string }> }>();
  const rows: Array<{ id: string }> = payload.data;
  return rows.map((row) => row.id);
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

  bookId = randomUUID();
  otherBookId = randomUUID();
  const now = new Date().toISOString();
  for (const id of [bookId, otherBookId]) {
    db.prepare(
      `INSERT INTO books (id, slug, title, language, visibility, created_at, updated_at)
       VALUES (?, ?, 'T', 'en', 'private', ?, ?)`,
    ).run(id, `book-${id}`, now, now);
  }

  insertReference('ref-uppercase-ascii', bookId, 'Book', 'Plain ascii title.', 1);
  insertReference('ref-unbackfilled', bookId, 'ÜberBLICK', 'Old row without a key.', 1);
  insertReference('ref-composed', bookId, 'Überblick', 'Composed accent.', 1);
  insertReference('ref-decomposed', bookId, 'U\u0308berblick', 'Decomposed accent.', 1);
  insertReference('ref-french', bookId, 'ÉCOLE', 'French accent.', 1);
  insertReference('ref-percent', bookId, '100% Wald', 'Literal percent.', 1);
  insertReference('ref-underscore', bookId, 'a_b', 'Literal underscore.', 1);
  insertReference('ref-backslash', bookId, 'a\\b', 'Literal backslash.', 1);
  insertReference('ref-distinct', bookId, 'Éclair', 'Distinct accented title.', 1);
  insertReference('ref-null-title', bookId, null, 'No title at all.', 1);
  insertReference('ref-unverified', bookId, 'Überblick', 'Unverified row.', 0);
  insertReference('ref-other-book', otherBookId, 'Überblick', 'Other book scope.', 1);
});

afterAll(() => {
  db.close();
});

describe('glossary title matching (real SQLite, issue #1603)', () => {
  it('mixed-case ASCII matches before and after the migration', async () => {
    expect(await fetchTerm('book')).toEqual(['ref-uppercase-ascii']);
  });

  it('does not match a legacy row before its normalized key is backfilled', async () => {
    const ids = await fetchTerm('überblick');
    expect(ids).not.toContain('ref-unbackfilled');
    expect(ids).not.toContain('ref-unverified');
    expect(ids).not.toContain('ref-other-book');
  });

  it('backfill makes legacy rows match without renaming the display title', () => {
    const before = db
      .prepare(`SELECT title FROM book_references WHERE id = 'ref-unbackfilled'`)
      .get() as { title: string };
    expect(before.title).toBe('ÜberBLICK');

    // Every non-NULL-title row starts without a key (12 rows minus the
    // untitled one), including both books.
    const totalChanged = backfillTitleKeys(db);
    expect(totalChanged).toBe(11);

    const after = db
      .prepare(`SELECT title, title_normalized FROM book_references WHERE id = 'ref-unbackfilled'`)
      .get() as { title: string; title_normalized: string };
    expect(after.title).toBe('ÜberBLICK');
    expect(after.title_normalized).toBe('überblick');
  });

  it('matches German and French titles across composed and decomposed spellings', async () => {
    const german = await fetchTerm('überblick');
    expect(german).toContain('ref-unbackfilled');
    expect(german).toContain('ref-composed');
    expect(german).toContain('ref-decomposed');

    const upperQuery = await fetchTerm('ÜBERBLICK');
    expect(upperQuery).toEqual(german);

    const french = await fetchTerm('école');
    expect(french).toContain('ref-french');
  });

  it('treats wildcards literally and keeps distinct accented titles distinct', async () => {
    expect(await fetchTerm('%')).toEqual(['ref-percent']);
    expect(await fetchTerm('_')).toEqual(['ref-underscore']);
    expect(await fetchTerm('\\')).toEqual(['ref-backslash']);

    const eclair = await fetchTerm('ecole');
    expect(eclair).not.toContain('ref-distinct');
    expect(await fetchTerm('éclair')).toContain('ref-distinct');
  });

  it('excludes unverified, untitled and other-book rows; paginates deterministically', async () => {
    const all = await fetchTerm('überblick');
    expect(all).not.toContain('ref-unverified');
    expect(all).not.toContain('ref-other-book');

    const untitled = await fetchTerm('no title at all');
    expect(untitled).not.toContain('ref-null-title');

    const page1 = await fetchTerm('überblick', 2, 0);
    const page2 = await fetchTerm('überblick', 2, 2);
    expect(page1).toEqual(all.slice(0, 2));
    expect(page2).toEqual(all.slice(2, 4));
  });
});
