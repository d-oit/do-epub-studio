/**
 * Focused integration tests for the bounded, generation-aware search index
 * (#1708). Runs against real in-memory SQLite with every migration applied in
 * filename order (same harness as feedback-provenance.test.ts), so the
 * migration chain and the production SQL in `lib/book-search-index.ts` are
 * exercised together rather than through a mocked client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { replaceBookSearchIndex } from '../lib/book-search-index';
import type { Env } from '../lib/env';

const MIGRATIONS_DIR = resolve(import.meta.dirname, '../../../../packages/schema/migrations');

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;
interface BoundStatement {
  all: () => unknown;
  run: () => unknown;
}
interface MinimalDb {
  prepare: (sql: string) => { bind: (...args: SqlValue[]) => BoundStatement };
  batch: (statements: BoundStatement[]) => Promise<unknown[]>;
}

let db: DatabaseSync;
let env: Env;

/** Minimal D1 surface used by `db/client.ts` (prepare/bind/all + batch). */
function makeSqliteDb(database: DatabaseSync): MinimalDb {
  const prepare = (sql: string) => {
    const statement = database.prepare(sql);
    return {
      bind: (...args: SqlValue[]): BoundStatement => ({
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

  const batch = async (statements: BoundStatement[]) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const results: unknown[] = [];
      for (const statement of statements) {
        results.push(await statement.run());
      }
      database.exec('COMMIT');
      return results;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };

  return { prepare, batch };
}

/**
 * Wraps `base` so the first FTS DELETE runs `beforeDelete` before executing —
 * deterministically simulating a newer worker that claims and completes a
 * later generation while this worker is stalled between its atomic claim and
 * its FTS writes.
 */
function makeInterleavedDb(base: MinimalDb, beforeDelete: () => Promise<void>): MinimalDb {
  let fired = false;
  return {
    prepare: (sql: string) => {
      const inner = base.prepare(sql);
      return {
        bind: (...args: SqlValue[]): BoundStatement => {
          const bound = inner.bind(...args);
          return {
            all: async () => {
              if (!fired && sql.includes('DELETE FROM book_content_fts')) {
                fired = true;
                await beforeDelete();
              }
              return bound.all();
            },
            run: () => bound.run(),
          };
        },
      };
    },
    batch: (statements: BoundStatement[]) => base.batch(statements),
  };
}

function seedBook(id: string): void {
  db.prepare(
    `INSERT INTO books (id, slug, title, language, visibility) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, id, id, 'en', 'public');
}

function indexRow(bookId: string): SqlRow {
  return {
    ...(db
      .prepare(`SELECT status, generation, chapter_count FROM book_search_index WHERE book_id = ?`)
      .get(bookId) as SqlRow),
  };
}

function ftsRows(bookId: string): SqlRow[] {
  return (
    db
      .prepare(
        `SELECT chapter_ref, content FROM book_content_fts WHERE book_id = ? ORDER BY chapter_ref`,
      )
      .all(bookId) as SqlRow[]
  ).map((row) => ({ ...row }));
}

beforeAll(() => {
  db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    db.exec(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
  }
  env = { DB: makeSqliteDb(db) } as unknown as Env;
});

afterAll(() => {
  db?.close();
});

describe('replaceBookSearchIndex', () => {
  it('indexes chapters in bounded batches and marks the generation complete', async () => {
    seedBook('book-batches');
    const chapters = Array.from({ length: 45 }, (_, i) => ({
      chapterRef: `ch-${String(i).padStart(2, '0')}`,
      content: `chapter content ${i}`,
    }));
    const result = await replaceBookSearchIndex(env, 'book-batches', chapters);
    expect(result.chapterCount).toBe(45);
    expect(indexRow('book-batches')).toMatchObject({
      status: 'complete',
      generation: 1,
      chapter_count: 45,
    });
    expect(ftsRows('book-batches')).toHaveLength(45);
  });

  it('claims the next generation atomically on each replace', async () => {
    seedBook('book-generations');
    await replaceBookSearchIndex(env, 'book-generations', [
      { chapterRef: 'ch-old', content: 'first generation' },
    ]);
    await replaceBookSearchIndex(env, 'book-generations', [
      { chapterRef: 'ch-new', content: 'second generation' },
    ]);
    expect(indexRow('book-generations')).toMatchObject({
      status: 'complete',
      generation: 2,
      chapter_count: 1,
    });
    expect(ftsRows('book-generations')).toEqual([
      { chapter_ref: 'ch-new', content: 'second generation' },
    ]);
  });

  it("a stale worker cannot delete or overwrite a newer generation's FTS rows", async () => {
    seedBook('book-race');
    // Worker A claims generation 1 and stalls before its FTS delete. While it
    // is stalled, worker B claims generation 2 and completes. When A resumes,
    // its generation-guarded FTS writes must no-op rather than delete or
    // overwrite B's rows.
    const staleEnv = {
      DB: makeInterleavedDb(makeSqliteDb(db), async () => {
        await replaceBookSearchIndex(env, 'book-race', [
          { chapterRef: 'ch-new', content: 'new generation content' },
        ]);
      }),
    } as unknown as Env;
    await replaceBookSearchIndex(staleEnv, 'book-race', [
      { chapterRef: 'ch-old', content: 'stale generation content' },
    ]);
    expect(ftsRows('book-race')).toEqual([
      { chapter_ref: 'ch-new', content: 'new generation content' },
    ]);
    expect(indexRow('book-race')).toMatchObject({
      status: 'complete',
      generation: 2,
      chapter_count: 1,
    });
  });
});

describe('migration chain', () => {
  it('applies cleanly when book_search_index already contains rows', () => {
    // A fresh empty database cannot catch a non-constant ADD COLUMN default:
    // SQLite only rejects `DEFAULT (datetime('now'))` on ADD COLUMN when the
    // table already has rows, which is the normal production migration case.
    const legacy = new DatabaseSync(':memory:');
    try {
      const files = readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      const cut = files.findIndex((f) => f.startsWith('0007-'));
      for (const file of files.slice(0, cut + 1)) {
        legacy.exec(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
      }
      legacy
        .prepare(`INSERT INTO books (id, slug, title, language, visibility) VALUES (?, ?, ?, ?, ?)`)
        .run('legacy-book', 'legacy-book', 'legacy-book', 'en', 'public');
      legacy
        .prepare(`INSERT INTO book_search_index (book_id, chapter_count) VALUES (?, ?)`)
        .run('legacy-book', 3);
      for (const file of files.slice(cut + 1)) {
        legacy.exec(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
      }
      const row = {
        ...(legacy
          .prepare(`SELECT status, generation, updated_at FROM book_search_index WHERE book_id = ?`)
          .get('legacy-book') as SqlRow),
      };
      expect(row).toMatchObject({ status: 'complete', generation: 1 });
      expect(row.updated_at).not.toBe('');
    } finally {
      legacy.close();
    }
  });
});
