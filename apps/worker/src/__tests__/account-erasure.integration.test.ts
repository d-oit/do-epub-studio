/**
 * Account erasure against real SQLite with every numbered migration applied.
 *
 * The assertions are about rows, not SQL text: after erasure no row keyed to
 * the account (by user id or lowercase email) may remain, while another
 * reader's data and audit history survive with a pseudonymised actor.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Env } from '../lib/env';
import { buildErasureStatements, eraseAccount, erasurePseudonym } from '../auth/account-erasure';

const MIGRATIONS_DIR = resolve(import.meta.dirname, '../../../../packages/schema/migrations');

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;
type RunnableStatement = { run: () => unknown };

let db: DatabaseSync;
let env: Env;
let userId: string;
let otherUserId: string;
let bookId: string;
const EMAIL = 'erase-me@example.com';

function makeSqliteEnv(database: DatabaseSync): Env {
  const prepare = (sql: string) => {
    const statement = database.prepare(sql);
    return {
      bind: (...args: SqlValue[]) => ({
        all: () => ({ results: statement.all(...args) as SqlRow[] }),
        run: () => {
          const result = statement.run(...args);
          return { meta: { changes: Number(result.changes) } };
        },
      }),
    };
  };

  const batch = async (statements: RunnableStatement[]) => {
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

function count(sql: string, ...args: SqlValue[]): number {
  const row = db.prepare(sql).get(...args) as { cnt: number } | undefined;
  return Number(row?.cnt ?? 0);
}

function seedAccount(id: string, email: string): void {
  db.prepare(`INSERT INTO users (id, email, global_role) VALUES (?, ?, 'reader')`).run(id, email);
  db.prepare(`INSERT INTO book_access_grants (id, book_id, email) VALUES (?, ?, ?)`).run(
    randomUUID(),
    bookId,
    email,
  );
  db.prepare(
    `INSERT INTO reader_sessions (id, book_id, email, session_token_hash, expires_at)
     VALUES (?, ?, ?, ?, '2099-01-01T00:00:00Z')`,
  ).run(randomUUID(), bookId, email, randomUUID());
  db.prepare(
    `INSERT INTO reading_progress (id, book_id, user_email, locator_json) VALUES (?, ?, ?, '{}')`,
  ).run(randomUUID(), bookId, email);
  db.prepare(
    `INSERT INTO bookmarks (id, book_id, user_email, locator_json) VALUES (?, ?, ?, '{}')`,
  ).run(randomUUID(), bookId, email);
  db.prepare(
    `INSERT INTO highlights (id, book_id, user_email, selected_text) VALUES (?, ?, ?, 'text')`,
  ).run(randomUUID(), bookId, email);
  const commentId = randomUUID();
  db.prepare(`INSERT INTO comments (id, book_id, user_email, body) VALUES (?, ?, ?, 'body')`).run(
    commentId,
    bookId,
    email,
  );
  db.prepare(
    `INSERT INTO reading_insights (id, book_id, user_email, bucket_date) VALUES (?, ?, ?, '2026-12-01')`,
  ).run(randomUUID(), bookId, email);
  db.prepare(
    `INSERT INTO notifications (id, user_email, book_id, comment_id, message)
     VALUES (?, ?, ?, ?, 'reply')`,
  ).run(randomUUID(), email, bookId, commentId);
  db.prepare(
    `INSERT INTO sync_state (id, user_email, entity_type, entity_id, operation, payload_json, idempotency_key)
     VALUES (?, ?, 'bookmark', ?, 'create', '{}', ?)`,
  ).run(randomUUID(), email, randomUUID(), randomUUID());
  db.prepare(
    `INSERT INTO annotation_interchange_documents (book_id, user_email, document_json)
     VALUES (?, ?, '{}')`,
  ).run(bookId, email);
  db.prepare(
    `INSERT INTO password_reset_tokens (id, email, user_id, token_hash, purpose, expires_at)
     VALUES (?, ?, ?, ?, 'admin_reset', '2099-01-01T00:00:00Z')`,
  ).run(randomUUID(), email, id, randomUUID());
  db.prepare(
    `INSERT INTO admin_sessions (id, user_id, token_hash, expires_at, last_used_at)
     VALUES (?, ?, ?, '2099-01-01T00:00:00Z', datetime('now'))`,
  ).run(randomUUID(), id, randomUUID());
  db.prepare(
    `INSERT INTO rate_limit_buckets (bucket_key, window_started_at, request_count)
     VALUES (?, 0, 3)`,
  ).run(`auth_failures:${email}`);
  db.prepare(
    `INSERT INTO audit_log (id, actor_email, entity_type, entity_id, action)
     VALUES (?, ?, 'user', ?, 'password-changed')`,
  ).run(randomUUID(), email, id);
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
  db.prepare(`INSERT INTO books (id, slug, title) VALUES (?, ?, 'Erasure Book')`).run(
    bookId,
    `erasure-${bookId}`,
  );

  userId = randomUUID();
  otherUserId = randomUUID();
  seedAccount(userId, EMAIL);
  seedAccount(otherUserId, 'keep-me@example.com');
});

afterAll(() => {
  db?.close();
});

describe('account erasure', () => {
  it('removes every row keyed to the account and keeps other readers intact', async () => {
    const result = await eraseAccount(env, { userId, email: EMAIL });

    expect(result.ok).toBe(true);

    const lower = EMAIL.toLowerCase();
    const tablesWithEmail = [
      'book_access_grants WHERE lower(email) = ?',
      'reader_sessions WHERE lower(email) = ?',
      'reading_progress WHERE lower(user_email) = ?',
      'bookmarks WHERE lower(user_email) = ?',
      'highlights WHERE lower(user_email) = ?',
      'comments WHERE lower(user_email) = ?',
      'reading_insights WHERE lower(user_email) = ?',
      'notifications WHERE lower(user_email) = ?',
      'sync_state WHERE lower(user_email) = ?',
      'annotation_interchange_documents WHERE lower(user_email) = ?',
      'password_reset_tokens WHERE lower(email) = ?',
    ];
    for (const target of tablesWithEmail) {
      expect(count(`SELECT COUNT(*) AS cnt FROM ${target}`, lower), target).toBe(0);
    }
    expect(
      count(
        'SELECT COUNT(*) AS cnt FROM rate_limit_buckets WHERE lower(bucket_key) LIKE ?',
        `%:${lower}`,
      ),
    ).toBe(0);

    expect(count('SELECT COUNT(*) AS cnt FROM users WHERE id = ?', userId)).toBe(0);
    expect(count('SELECT COUNT(*) AS cnt FROM admin_sessions WHERE user_id = ?', userId)).toBe(0);

    // The other reader is untouched.
    expect(count('SELECT COUNT(*) AS cnt FROM users WHERE id = ?', otherUserId)).toBe(1);
    expect(
      count(
        'SELECT COUNT(*) AS cnt FROM reader_sessions WHERE lower(email) = ?',
        'keep-me@example.com',
      ),
    ).toBe(1);

    // Audit history survives with a pseudonymised actor, never the email.
    const pseudonym = erasurePseudonym(userId);
    expect(count('SELECT COUNT(*) AS cnt FROM audit_log WHERE lower(actor_email) = ?', lower)).toBe(
      0,
    );
    expect(
      count('SELECT COUNT(*) AS cnt FROM audit_log WHERE actor_email = ?', pseudonym),
    ).toBeGreaterThan(0);
  });

  it('refuses demo accounts without deleting anything', async () => {
    const demoId = randomUUID();
    db.prepare(
      `INSERT INTO users (id, email, global_role, created_by_demo) VALUES (?, 'demo@example.com', 'reader', 1)`,
    ).run(demoId);

    const result = await eraseAccount(env, { userId: demoId, email: 'demo@example.com' });

    expect(result).toMatchObject({ ok: false, status: 403, code: 'DEMO_ACCOUNT_PROTECTED' });
    expect(count('SELECT COUNT(*) AS cnt FROM users WHERE id = ?', demoId)).toBe(1);
  });

  it('refuses to erase the last administrator', async () => {
    const adminId = randomUUID();
    db.prepare(
      `INSERT INTO users (id, email, global_role) VALUES (?, 'solo-admin@example.com', 'admin')`,
    ).run(adminId);

    const result = await eraseAccount(env, {
      userId: adminId,
      email: 'solo-admin@example.com',
    });

    expect(result).toMatchObject({ ok: false, status: 409, code: 'LAST_ADMIN' });
    expect(count('SELECT COUNT(*) AS cnt FROM users WHERE id = ?', adminId)).toBe(1);
  });

  it('builds a foreign-key-safe statement order ending with the users row', () => {
    const statements = buildErasureStatements('u1', 'A@Example.com');
    expect(statements.at(-1)?.sql).toBe('DELETE FROM users WHERE id = ?');
    const grantClear = statements.findIndex((s) => s.sql.includes('invited_by_user_id = NULL'));
    const grantDelete = statements.findIndex((s) =>
      s.sql.startsWith('DELETE FROM book_access_grants'),
    );
    expect(grantClear).toBeGreaterThanOrEqual(0);
    expect(grantClear).toBeLessThan(grantDelete);
  });
});
