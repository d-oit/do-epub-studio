#!/usr/bin/env node
// scripts/backfill-glossary-title-keys.mjs
// Issue #1603: fill the nullable `title_normalized` key on book_references
// (migration 0029-glossary-title-normalized) from the row's existing title.
//
// The key is computed with the same routine the write paths use —
// `normalizeTitleKey` from `packages/shared/src/case-fold.ts` (NFC compose +
// locale-independent lowercase). scripts/__tests__ enforces byte-identical
// parity between this copy and the shared implementation so the two can never
// drift.
//
// Idempotent: only ever fills rows WHERE title_normalized IS NULL AND title
// IS NOT NULL, so it is safe to re-run. Bounded batching (LIMIT per pass,
// loop) avoids unbounded reads and is restartable after interruption.
//
// Usage: node scripts/backfill-glossary-title-keys.mjs
//   (requires TURSO_DATABASE_URL / TURSO_AUTH_TOKEN, same as
//   scripts/backfill-user-ids.mjs)
//
// The DB transport is injectable for tests: `db(sql, args) -> { rowsAffected }`.

import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const workerRequire = createRequire(resolve(__dirname, '../apps/worker/package.json'));

export const BATCH_LIMIT = 500;

// Keep byte-identical with normalizeTitleKey in packages/shared/src/case-fold.ts
// (parity is enforced by scripts/__tests__/backfill-glossary-title-keys.test.ts).
export function normalizeTitleKey(value) {
  if (!value) return '';
  return value.normalize('NFC').toLowerCase();
}

const SELECT_BATCH = (limit) => `
SELECT id, title FROM book_references
WHERE title_normalized IS NULL AND title IS NOT NULL
LIMIT ${limit}`;

const UPDATE_ROW = 'UPDATE book_references SET title_normalized = ? WHERE id = ?';

async function runBatch(db, limit) {
  const res = await db(SELECT_BATCH(limit));
  const rows = res?.rows ?? res?.results ?? res ?? [];
  let changed = 0;
  for (const row of rows) {
    const out = await db(UPDATE_ROW, [normalizeTitleKey(row.title), row.id]);
    changed += Number(out?.rowsAffected ?? 0);
  }
  return changed;
}

/**
 * Backfill title_normalized for all reference rows.
 *
 * @param {object} opts
 * @param {(sql:string, args?:Array<string|number|null>)=>Promise<{rowsAffected?:number, rows?:unknown[]}>} opts.db
 * @param {number} [opts.batchLimit]
 * @param {object} [opts.log]
 * @returns {Promise<{ok: boolean, totalChanged: number}>}
 */
export async function backfillGlossaryTitleKeys({ db, batchLimit = BATCH_LIMIT, log = console }) {
  let totalChanged = 0;
  let changed = 0;
  do {
    changed = await runBatch(db, batchLimit);
    totalChanged += changed;
  } while (changed >= batchLimit);

  log.log(`✓ Backfilled title_normalized on ${totalChanged} row(s).`);
  return { ok: true, totalChanged };
}

function buildCliDb(env = {}) {
  const url = env.TURSO_DATABASE_URL;
  if (!url) return null;
  const { createClient } = workerRequire('@libsql/client');
  const client = createClient({ url, authToken: env.TURSO_AUTH_TOKEN });
  return (sql, args = []) => client.execute({ sql, args });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const db = buildCliDb(process.env);
  if (!db) {
    console.error('✗ TURSO_DATABASE_URL is not set; a DB transport is required.');
    process.exitCode = 1;
    process.exit(1);
  }
  backfillGlossaryTitleKeys({ db }).catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
  });
}
