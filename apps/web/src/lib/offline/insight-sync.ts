import { apiRequest } from '../api';
import { getReadingActivityConsent } from '../reading-activity-consent';
import { markReadingInsightSynced } from './db';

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
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error(`batchSize must be a positive integer (got ${batchSize})`);
  }
  const batches: T[][] = [];
  for (let i = 0; i < entries.length; i += batchSize) {
    batches.push(entries.slice(i, i + batchSize));
  }
  return batches;
}

export async function uploadInsightBuckets(
  bookId: string,
  pending: { date: string; activeMinutes: number; activePages: number; lastUpdated: number }[],
  sessionToken: string,
): Promise<void> {
  // Consent gate: without an explicit opt-in nothing is uploaded and the
  // local entries stay pending (they are not marked synced).
  if (getReadingActivityConsent() !== 'granted') return;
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
      await markReadingInsightSynced(bookId, entry.date, entry.lastUpdated);
    }
  }
}
