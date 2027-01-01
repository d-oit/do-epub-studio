import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { isAppError, toApiError } from '@do-epub-studio/shared';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import * as authMiddleware from '../auth/middleware';
import { collectionsRouter } from '../routes/collections';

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

// Issue #1692: worker integration fixture for reader-managed collections.
// Runs the real route + real migrations over an in-memory SQLite so the
// grant-enforcement semantics (allowed=1, revoked_at, expires_at, archived
// books, per-user ownership) are verified against an actual query engine,
// not SQL string matching.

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

function authAs(email: string): AuthContext {
  return {
    sessionId: 'session-1',
    bookId: 'book-1',
    email,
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
}

function firstCollectionId(list: Array<{ id: string }>): string {
  const id = list[0]?.id;
  if (!id) throw new Error('expected at least one collection');
  return id;
}

const NOW = '2026-01-01 00:00:00';

// UUID-format book ids: CollectionItemAddSchema requires z.string().uuid(),
// so non-uuid ids would fail validation (400) before the handler runs.
const BOOK_ACTIVE = '10000000-0000-4000-8000-000000000001';
const BOOK_REVOKED = '10000000-0000-4000-8000-000000000002';
const BOOK_EXPIRED = '10000000-0000-4000-8000-000000000003';
const BOOK_DISALLOWED = '10000000-0000-4000-8000-000000000004';
const BOOK_NOGRANT = '10000000-0000-4000-8000-000000000005';
const BOOK_OTHER = '10000000-0000-4000-8000-000000000006';
const BOOK_ARCHIVED = '10000000-0000-4000-8000-000000000007';

function insertBook(id: string, opts?: { archived?: boolean }) {
  db.prepare(
    `INSERT INTO books (id, slug, title, author_name, language, visibility, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, 'Test Author', 'en', 'private', ?, ?, ?)`,
  ).run(id, `slug-${id}`, `Title ${id}`, NOW, NOW, opts?.archived ? NOW : null);
}

function insertGrant(
  id: string,
  bookId: string,
  email: string,
  opts?: { allowed?: number; revoked?: boolean; expiresAt?: string | null },
) {
  db.prepare(
    `INSERT INTO book_access_grants (id, book_id, email, mode, allowed, expires_at, created_at, updated_at, revoked_at)
     VALUES (?, ?, ?, 'private', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    bookId,
    email,
    opts?.allowed ?? 1,
    opts?.expiresAt === undefined ? null : opts.expiresAt,
    NOW,
    NOW,
    opts?.revoked ? NOW : null,
  );
}

async function api(path: string, init?: RequestInit) {
  const res = await app.fetch(
    new Request(`http://localhost/api/collections${path}`, {
      headers: { 'Content-Type': 'application/json', ...init?.headers },
      ...init,
    }),
    env,
    makePassThroughContext(),
  );
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    data?: unknown;
    error?: { code?: string };
  } | null;
  return { status: res.status, body };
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
  app.route('/api/collections', collectionsRouter);
  // Mirror the real app's error mapping (apps/worker/src/app.ts onError):
  // AppError subclasses carry their HTTP status, anything else is a 500.
  app.onError((err, c) => {
    const status = isAppError(err) ? err.statusCode : 500;
    return c.json(
      { ok: false, error: { ...toApiError(err, 'test-trace'), status } } as never,
      status as 400 | 401 | 403 | 404 | 500,
    );
  });

  // Book grant matrix for the READER:
  // b-active: allowed, unrevoked, unexpired   -> addable + listed
  // b-revoked: revoked_at set                 -> 403 on add, hidden from list
  // b-expired: expires_at in the past         -> 403 on add, hidden from list
  // b-disallowed: allowed = 0                 -> 403 on add, hidden from list
  // b-nogrant: no grant row at all            -> 403 on add, hidden from list
  // b-other: grant belongs to OTHER only      -> 403 on add, hidden from list
  // b-archived: active grant but archived     -> addable, hidden from list
  insertBook(BOOK_ACTIVE);
  insertGrant('g-active', BOOK_ACTIVE, READER);
  insertBook(BOOK_REVOKED);
  insertGrant('g-revoked', BOOK_REVOKED, READER, { revoked: true });
  insertBook(BOOK_EXPIRED);
  insertGrant('g-expired', BOOK_EXPIRED, READER, { expiresAt: '2020-01-01 00:00:00' });
  insertBook(BOOK_DISALLOWED);
  insertGrant('g-disallowed', BOOK_DISALLOWED, READER, { allowed: 0 });
  insertBook(BOOK_NOGRANT);
  insertBook(BOOK_OTHER);
  insertGrant('g-other', BOOK_OTHER, OTHER);
  insertBook(BOOK_ARCHIVED, { archived: true });
  insertGrant('g-archived', BOOK_ARCHIVED, READER);
});

afterAll(() => {
  db.close();
});

describe('collections grant enforcement (issue #1692)', () => {
  it('creates a collection for the authenticated reader', async () => {
    currentTestAuth = authAs(READER);
    const { status, body } = await api('', {
      method: 'POST',
      body: JSON.stringify({ name: 'Favorites' }),
    });
    expect(status).toBe(201);
    expect((body?.data as { name: string }).name).toBe('Favorites');
  });

  it('enforces the grant matrix when adding books', async () => {
    currentTestAuth = authAs(READER);
    const list = await api('');
    const collections = (list.body?.data ?? []) as Array<{ id: string }>;
    const collectionId = firstCollectionId(collections);

    const add = (bookId: string) =>
      api(`/${collectionId}/items`, { method: 'POST', body: JSON.stringify({ bookId }) });

    expect((await add(BOOK_ACTIVE)).status).toBe(201);
    expect((await add(BOOK_REVOKED)).status).toBe(403);
    expect((await add(BOOK_EXPIRED)).status).toBe(403);
    expect((await add(BOOK_DISALLOWED)).status).toBe(403);
    expect((await add(BOOK_NOGRANT)).status).toBe(403);
    expect((await add(BOOK_OTHER)).status).toBe(403);
  });

  it('lists only books with an active grant and hides archived books', async () => {
    currentTestAuth = authAs(READER);
    const list = await api('');
    const collections = (list.body?.data ?? []) as Array<{ id: string }>;
    const collectionId = firstCollectionId(collections);

    // Seed memberships directly so the list query (not the add guard) is
    // what filters each grant state.
    const insertItem = db.prepare(
      `INSERT OR IGNORE INTO reader_collection_items (collection_id, book_id, sort_order) VALUES (?, ?, 0)`,
    );
    for (const bookId of [
      BOOK_ACTIVE,
      BOOK_REVOKED,
      BOOK_EXPIRED,
      BOOK_DISALLOWED,
      BOOK_NOGRANT,
      BOOK_OTHER,
      BOOK_ARCHIVED,
    ]) {
      insertItem.run(collectionId, bookId);
    }

    const { status, body } = await api(`/${collectionId}/items`);
    expect(status).toBe(200);
    const items = (body?.data ?? []) as Array<{ bookId: string }>;
    expect(items.map((i) => i.bookId)).toEqual([BOOK_ACTIVE]);
  });

  it('returns 404 (not 403) when another reader accesses the collection', async () => {
    currentTestAuth = authAs(READER);
    const list = await api('');
    const collections = (list.body?.data ?? []) as Array<{ id: string }>;
    const collectionId = firstCollectionId(collections);

    currentTestAuth = authAs(OTHER);
    expect(
      (await api(`/${collectionId}`, { method: 'PATCH', body: JSON.stringify({ name: 'x' }) }))
        .status,
    ).toBe(404);
    expect((await api(`/${collectionId}`, { method: 'DELETE' })).status).toBe(404);
    expect((await api(`/${collectionId}/items`)).status).toBe(404);
    expect(
      (
        await api(`/${collectionId}/items`, {
          method: 'POST',
          body: JSON.stringify({ bookId: BOOK_ACTIVE }),
        })
      ).status,
    ).toBe(404);
    expect((await api(`/${collectionId}/items/${BOOK_ACTIVE}`, { method: 'DELETE' })).status).toBe(
      404,
    );

    // The other reader sees none of the victim's collections in their list.
    const otherList = await api('');
    expect((otherList.body?.data ?? []) as unknown[]).toHaveLength(0);
  });

  it('removes a book from the owner collection', async () => {
    currentTestAuth = authAs(READER);
    const list = await api('');
    const collections = (list.body?.data ?? []) as Array<{ id: string }>;
    const collectionId = firstCollectionId(collections);

    const before = await api(`/${collectionId}/items`);
    expect(((before.body?.data ?? []) as unknown[]).length).toBeGreaterThan(0);

    expect((await api(`/${collectionId}/items/${BOOK_ACTIVE}`, { method: 'DELETE' })).status).toBe(
      200,
    );

    const after = await api(`/${collectionId}/items`);
    expect((after.body?.data ?? []) as unknown[]).toHaveLength(0);
  });
});
