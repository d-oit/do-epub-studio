import { apiRequest } from '../api';
import { getReadingInsight, saveReadingInsight } from './db';

/**
 * Upload pending reading-day buckets (issue #1604).
 *
 * Days are uploaded in bounded chunks so a single request never exceeds the
 * worker's bucket limit, and a day is acknowledged only after the upload that
 * included its snapshot succeeded. A failed upload leaves the entry pending so
 * the next sync re-sends it.
 */

export const INSIGHT_SYNC_BATCH_SIZE = 100;

/**
 * Chunk entries into bounded batches. Kept as a pure function so callers can
 * walk the batches instead of materializing every request up front.
 */
export function chunkInsightBatches<T>(entries: T[], batchSize: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < entries.length; i += batchSize) {
    batches.push(entries.slice(i, i + batchSize));
  }
  return batches;
}

async function acknowledgeSynced(bookId: string, date: string, lastUpdated: number): Promise<void> {
  const current = await getReadingInsight(bookId, date);
  if (!current || current.lastUpdated !== lastUpdated) return;
  await saveReadingInsight({ ...current, dirty: false });
}

export async function uploadInsightBuckets(
  bookId: string,
  pending: { date: string; activeMinutes: number; activePages: number; lastUpdated: number }[],
  sessionToken: string,
): Promise<void> {
  for (const batch of chunkInsightBatches(pending, INSIGHT_SYNC_BATCH_SIZE)) {
    await apiRequest(`/api/books/${bookId}/insights/sync`, {
      method: 'POST',
      token: sessionToken,
      body: JSON.stringify({
        bookId,
        buckets: batch.map((e) => ({
          date: e.date,
          activeMinutes: e.activeMinutes,
          activePages: e.activePages,
        })),
      }),
    });
    for (const entry of batch) {
      await acknowledgeSynced(bookId, entry.date, entry.lastUpdated);
    }
  }
}
