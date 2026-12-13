import { describe, it, expect } from 'vitest';
import {
  backfillGlossaryTitleKeys,
  normalizeTitleKey,
  BATCH_LIMIT,
} from '../backfill-glossary-title-keys.mjs';
import { normalizeTitleKey as sharedNormalizeTitleKey } from '../../packages/shared/src/case-fold';

type SqlRunner = (
  sql: string,
  args?: Array<string | number | null>,
) => Promise<{ rowsAffected?: number; rows?: Record<string, string>[] }>;

function makeSeededDb(rows: Array<{ id: string; title: string }>): {
  db: SqlRunner;
  updates: Array<{ id: string; key: string }>;
} {
  const updates: Array<{ id: string; key: string }> = [];
  const pending = [...rows];
  const db: SqlRunner = async (sql, args) => {
    if (sql.includes('SELECT')) {
      const batch = pending.splice(0, BATCH_LIMIT);
      return { rows: batch.map((r) => ({ id: r.id, title: r.title })) };
    }
    if (sql.includes('UPDATE')) {
      const [key, id] = args as [string, string];
      updates.push({ id, key });
      return { rowsAffected: 1 };
    }
    return {};
  };
  return { db, updates };
}

describe('backfill-glossary-title-keys.mjs (issue #1603)', () => {
  it('uses the same routine as the application write paths', () => {
    const cases = [
      'Warp threshold',
      'Überblick',
      'U\u0308berblick',
      'ÜBERBLICK',
      'École',
      'e\u0301cole',
      'ÉCOLE',
      '100% Wald',
      'a_b',
      'a\\b',
    ];
    for (const title of cases) {
      expect(normalizeTitleKey(title)).toBe(sharedNormalizeTitleKey(title));
    }
    expect(normalizeTitleKey(null)).toBe(sharedNormalizeTitleKey(null));
  });

  it('backfills rows in bounded, restartable batches and only once', async () => {
    const rows = Array.from({ length: BATCH_LIMIT + 3 }, (_, i) => ({
      id: `ref-${i}`,
      title: `Term ${i}`,
    }));
    const { db, updates } = makeSeededDb(rows);

    const first = await backfillGlossaryTitleKeys({ db, log: { log: () => {} } });
    expect(first.ok).toBe(true);
    expect(first.totalChanged).toBe(rows.length);
    expect(updates).toHaveLength(rows.length);

    // Re-run: nothing left to fill.
    const second = await backfillGlossaryTitleKeys({ db, log: { log: () => {} } });
    expect(second.totalChanged).toBe(0);

    // Keys are normalized, original titles untouched.
    expect(updates[0]).toEqual({ id: 'ref-0', key: 'term 0' });
  });
});
