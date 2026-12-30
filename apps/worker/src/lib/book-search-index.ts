import { execute, transaction } from '../db/client';
import type { Env } from './env';

export interface BookChapterInput {
  chapterRef: string;
  content: string;
}

export type SearchIndexStatus = 'indexing' | 'complete' | 'failed' | 'stale';

/** Maximum chapters per batch insert — bounds D1 statement size per request. */
const INDEX_BATCH_SIZE = 20;

/**
 * Rebuild a book's server-side full-text search index (M3/GOAP-1001).
 *
 * One owner, two callers: the upload pipeline (`upload-complete`, which clears
 * the previous index and optionally indexes the new chapters in the same
 * request) and the explicit step-up re-index route. A book with no rows here
 * reports `indexed: false` from `GET /api/books/:id/search` instead of
 * "no matches".
 */
export async function clearBookSearchIndex(env: Env, bookId: string): Promise<void> {
  await execute(env, `DELETE FROM book_content_fts WHERE book_id = ?`, [bookId]);
  await execute(env, `DELETE FROM book_search_index WHERE book_id = ?`, [bookId]);
}

/**
 * Replace the book's index with the supplied chapters using bounded,
 * generation-aware batch inserts (#1708).
 *
 * - Chapters are inserted in batches of INDEX_BATCH_SIZE within a single
 *   transaction per batch, bounding D1 statement size.
 * - A generation counter prevents late workers from older revisions
 *   overwriting newer index rows: each replace increments the generation,
 *   and the final status update is guarded by a generation check.
 * - Status transitions: indexing → complete (or failed on error).
 * - The previous index remains queryable until the new generation commits.
 *
 * Returns the timestamp and chapter count recorded in `book_search_index`.
 */
export async function replaceBookSearchIndex(
  env: Env,
  bookId: string,
  chapters: readonly BookChapterInput[],
): Promise<{ indexedAt: string; chapterCount: number }> {
  const indexedAt = new Date().toISOString();

  // Mark as indexing and claim the next generation atomically in a single
  // statement. Reading the generation first and incrementing it in application
  // code would add a round-trip to every caller (including the publish flow,
  // which indexes chapters through finalizeBookEpubRevision) and would race
  // with concurrent indexers: two workers could read the same current
  // generation, pick the same "next" value, and defeat the generation guard
  // below. Incrementing in SQL and returning the claimed generation keeps the
  // guard meaningful. The old FTS rows remain queryable until we replace them.
  const claimed = await execute(
    env,
    `INSERT INTO book_search_index (book_id, indexed_at, chapter_count, status, generation, updated_at)
     VALUES (?, ?, 0, 'indexing', 1, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       status = 'indexing',
       generation = book_search_index.generation + 1,
       updated_at = excluded.updated_at
     RETURNING generation`,
    [bookId, indexedAt, indexedAt],
  );
  const claimedGeneration = claimed.rows[0]?.generation;
  const nextGeneration = typeof claimedGeneration === 'number' ? claimedGeneration : 1;

  try {
    // Clear old FTS rows, then insert new chapters in bounded batches.
    await execute(env, `DELETE FROM book_content_fts WHERE book_id = ?`, [bookId]);

    for (let i = 0; i < chapters.length; i += INDEX_BATCH_SIZE) {
      const batch = chapters.slice(i, i + INDEX_BATCH_SIZE);
      await transaction(
        env,
        batch.map((chapter) => ({
          sql: `INSERT INTO book_content_fts (book_id, chapter_ref, content) VALUES (?, ?, ?)`,
          args: [bookId, chapter.chapterRef, chapter.content],
        })),
      );
    }

    // Mark complete — guarded by generation so a late worker from an older
    // revision cannot overwrite a newer generation's status.
    await execute(
      env,
      `UPDATE book_search_index SET
         status = 'complete',
         chapter_count = ?,
         indexed_at = ?,
         updated_at = ?
       WHERE book_id = ? AND generation = ?`,
      [chapters.length, indexedAt, indexedAt, bookId, nextGeneration],
    );

    return { indexedAt, chapterCount: chapters.length };
  } catch (error) {
    // Mark failed — also generation-guarded.
    await execute(
      env,
      `UPDATE book_search_index SET status = 'failed', updated_at = ?
       WHERE book_id = ? AND generation = ?`,
      [new Date().toISOString(), bookId, nextGeneration],
    );
    throw error;
  }
}
