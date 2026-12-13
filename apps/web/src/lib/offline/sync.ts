/**
 * Public sync API facade. The drain engine (single-flight wake-ups, retry
 * timers, session guards) lives in `sync-engine.ts`; connectivity wake-ups in
 * `sync-online-listener.ts`. Everything remains importable from here so the
 * `lib/offline` barrel and existing call sites keep their import paths.
 */

import { v4 as uuidv4 } from 'uuid';
import { addToSyncQueue, type SyncQueueItem } from './db';
import { ensureDrain } from './sync-engine';
import type { FeedbackSyncPayload } from './sync-item';

export { setupOnlineListener } from './sync-online-listener';
export {
  cancelPendingRetry,
  resetDrainPromise,
  retrySyncItem,
  generateMutationId,
  setPermissionRevokedCallback,
  syncAll,
} from './sync-engine';

export async function queueSync(
  type: 'progress' | 'annotation' | 'reading-insight' | 'feedback',
  payload: unknown,
  mutationId: string,
): Promise<void> {
  const item: SyncQueueItem = {
    id: uuidv4(),
    type,
    payload,
    mutationId,
    createdAt: Date.now(),
    attempts: 0,
  };
  await addToSyncQueue(item);
  void ensureDrain();
}

export async function queueFeedbackSubmission(payload: FeedbackSyncPayload): Promise<void> {
  await queueSync('feedback', payload, payload.mutationId);
}
