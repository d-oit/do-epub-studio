#!/usr/bin/env node
// scripts/seed-author-round-trip.mjs
// Issue #1544 Creator-to-Author round trip: local-only fixtures for the real
// stack journey (apps/tests/author-round-trip-real-stack.spec.ts).
//
// Writes into the local D1 sqlite file that `wrangler dev` reads. It provisions:
//  * a book (slug AUTHOR_ROUND_TRIP_BOOK_SLUG, default "author-round-trip"),
//  * an admin user with a step-up admin session (token hashed with SHA-256,
//    the same scheme as apps/worker/src/auth/admin-middleware.ts hashToken),
//    so the real admin upload endpoints accept the fixed bearer token,
//  * an author grant (authoring_allowed) + live reader session for the same
//    book, so import/preview/apply/publish run through the book-scoped
//    author auth path,
//  * a creator assignment (book_creators) + reader session for the creator
//    disposition endpoint,
//  * a submitter grant (comments_allowed) + reader session for the feedback
//    submit endpoint,
//  * a manuscript draft row (version 1) whose content the round trip replaces.
//
// FAIL-CLOSED: refuses production-like environments and any non-file DB URL.
// The fixed session tokens are test-only and are never valid outside this local
// database. Idempotent: reruns reset the fixture rows it owns (re-run the seed
// before each spec run — the journey is stateful by design).
//
// Usage: TURSO_DATABASE_URL=file:<path-to-d1-sqlite> node scripts/seed-author-round-trip.mjs

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const BOOK_SLUG = process.env.AUTHOR_ROUND_TRIP_BOOK_SLUG ?? 'author-round-trip';
export const BOOK_ID = 'roundtrip-book-1';
export const ADMIN_EMAIL = 'roundtrip.admin@example.local';
export const AUTHOR_EMAIL = 'roundtrip.author@example.local';
export const CREATOR_EMAIL = 'roundtrip.creator@example.local';
export const SUBMITTER_EMAIL = 'roundtrip.submitter@example.local';
export const ADMIN_SESSION_TOKEN = 'roundtrip-admin-session-token';
export const AUTHOR_SESSION_TOKEN = 'roundtrip-author-session-token';
export const CREATOR_SESSION_TOKEN = 'roundtrip-creator-session-token';
export const SUBMITTER_SESSION_TOKEN = 'roundtrip-submitter-session-token';

const ADMIN_USER_ID = 'roundtrip-user-admin';
const AUTHOR_USER_ID = 'roundtrip-user-author';
const CREATOR_USER_ID = 'roundtrip-user-creator';
const SUBMITTER_USER_ID = 'roundtrip-user-submitter';

export function sha256Hex(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function checkGuards(env = {}) {
  const url = env.TURSO_DATABASE_URL ?? '';
  if (env.ENVIRONMENT === 'production' || env.CF_PAGES === '1') {
    return 'refusing: production-like environment';
  }
  if (!url.startsWith('file:')) {
    return 'refusing: TURSO_DATABASE_URL must be a local file: URL';
  }
  if (/production/i.test(url)) {
    return 'refusing: database URL names production';
  }
  return null;
}

export function seed(db) {
  const now = "datetime('now')";
  const future = "datetime('now', '+1 day')";

  db.exec('BEGIN');
  try {
    // Reset fixture rows this script owns (idempotent reseed). Feedback events
    // and replies cascade with their editorial_feedback rows.
    db.prepare('DELETE FROM editorial_feedback WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM book_creators WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM book_access_grants WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM reader_sessions WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM author_assets WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM book_files WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM book_manuscript_drafts WHERE book_id = ?').run(BOOK_ID);
    db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(ADMIN_USER_ID);
    db.prepare('DELETE FROM users WHERE id IN (?, ?, ?, ?)').run(
      ADMIN_USER_ID,
      AUTHOR_USER_ID,
      CREATOR_USER_ID,
      SUBMITTER_USER_ID,
    );
    db.prepare('DELETE FROM books WHERE id = ?').run(BOOK_ID);

    db.prepare(
      `INSERT INTO books (id, slug, title, visibility, created_at, updated_at)
       VALUES (?, ?, 'Author Round Trip Book', 'private', ${now}, ${now})`,
    ).run(BOOK_ID, BOOK_SLUG);

    for (const [id, email, displayName, globalRole] of [
      [ADMIN_USER_ID, ADMIN_EMAIL, 'Round Trip Admin', 'admin'],
      [AUTHOR_USER_ID, AUTHOR_EMAIL, 'Round Trip Author', 'reader'],
      [CREATOR_USER_ID, CREATOR_EMAIL, 'Round Trip Creator', 'reader'],
      [SUBMITTER_USER_ID, SUBMITTER_EMAIL, 'Round Trip Submitter', 'reader'],
    ]) {
      db.prepare(
        `INSERT INTO users (id, email, display_name, global_role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ${now}, ${now})
         ON CONFLICT(email) DO UPDATE SET
           id = excluded.id,
           display_name = excluded.display_name,
           global_role = excluded.global_role`,
      ).run(id, email, displayName, globalRole);
    }

    const insertGrant = db.prepare(
      `INSERT INTO book_access_grants
         (id, book_id, email, password_hash, mode, allowed, comments_allowed,
          offline_allowed, authoring_allowed, expires_at, invited_by_user_id,
          created_at, updated_at, revoked_at)
       VALUES (?, ?, ?, 'roundtrip-no-password', 'private', 1, ?, 1, ?, NULL, NULL, ${now}, ${now}, NULL)`,
    );
    insertGrant.run('roundtrip-grant-author', BOOK_ID, AUTHOR_EMAIL, 1, 1);
    insertGrant.run('roundtrip-grant-creator', BOOK_ID, CREATOR_EMAIL, 0, 0);
    insertGrant.run('roundtrip-grant-submitter', BOOK_ID, SUBMITTER_EMAIL, 1, 0);

    db.prepare(
      `INSERT INTO book_creators (id, book_id, user_id, created_at)
       VALUES ('roundtrip-assign-creator', ?, ?, ${now})`,
    ).run(BOOK_ID, CREATOR_USER_ID);

    const insertSession = db.prepare(
      `INSERT INTO reader_sessions (id, book_id, email, session_token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ${future}, ${now})`,
    );
    insertSession.run(
      'roundtrip-session-author',
      BOOK_ID,
      AUTHOR_EMAIL,
      sha256Hex(AUTHOR_SESSION_TOKEN),
    );
    insertSession.run(
      'roundtrip-session-creator',
      BOOK_ID,
      CREATOR_EMAIL,
      sha256Hex(CREATOR_SESSION_TOKEN),
    );
    insertSession.run(
      'roundtrip-session-submitter',
      BOOK_ID,
      SUBMITTER_EMAIL,
      sha256Hex(SUBMITTER_SESSION_TOKEN),
    );

    db.prepare(
      `INSERT INTO admin_sessions
         (id, user_id, token_hash, expires_at, revoked_at, created_at, last_used_at, assurance_level)
       VALUES ('roundtrip-session-admin', ?, ?, ${future}, NULL, ${now}, ${now}, 'step_up')`,
    ).run(ADMIN_USER_ID, sha256Hex(ADMIN_SESSION_TOKEN));

    const placeholderPublication = JSON.stringify({
      title: 'Placeholder Draft',
      creators: ['Round Trip Seed'],
      language: 'en',
      identifier: 'urn:uuid:00000000-0000-0000-0000-000000000001',
      chapters: [
        {
          id: 'seed-chapter',
          title: 'Seed Chapter',
          order: 0,
          contentHtml: '<p>placeholder</p>',
        },
      ],
      stylesheetAssetIds: [],
    });
    db.prepare(
      `INSERT INTO book_manuscript_drafts (book_id, publication_json, draft_version, created_at, updated_at)
       VALUES (?, ?, 1, ${now}, ${now})`,
    ).run(BOOK_ID, placeholderPublication);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { bookId: BOOK_ID, bookSlug: BOOK_SLUG };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const refusal = checkGuards(process.env);
  if (refusal) {
    console.error(`✗ ${refusal}`);
    process.exitCode = 1;
  } else {
    const path = process.env.TURSO_DATABASE_URL.slice('file:'.length);
    const db = new DatabaseSync(path);
    try {
      const out = seed(db);
      console.log(`✓ author round trip seeded: ${JSON.stringify(out)}`);
    } finally {
      db.close();
    }
  }
}
