import { removeSyncQueueItem, type SyncQueueItem } from './db';
import { settleAnnotationCreation } from './annotation-mutations';
import { markAsSynced, type ItemSyncResult } from './sync-item';
import { useReaderStore } from '../../stores/reader';
import { logClientEvent } from '../client-logger';
import { clearResolvedConflicts } from './conflict-resolution';
import { buildCanonicalAnnotationEntry } from './sync-canonical-entry';

export interface SyncSuccessContext {
  item: SyncQueueItem;
  result: ItemSyncResult;
  annotationCreation: boolean;
  capturedToken: string | null;
  capturedBookId: string | null;
  processed: Set<string>;
  syncedMutationIds: Set<string>;
  traceId: string;
  spanId: string;
  /** Token-only session guard, owned by the orchestrator (issue #1653). */
  isTokenCurrent: () => boolean;
  /** Token + book session guard, owned by the orchestrator (issue #1653). */
  isSessionCurrent: () => boolean;
}

/**
 * Outcome handling for one successfully synced item, extracted from
 * attemptSync (issue #1653) to restore headroom under the 500-line cap.
 * Session checks are injected by the orchestrator, which also owns the abort
 * decision, retry timers and single-flight drain; this module only settles
 * the item's outcome. Returns 'abort' when the session changed mid-handling
 * so the orchestrator stops the pass exactly where the inline branch used to
 * `return`.
 */
export async function settleSuccessfulItem(ctx: SyncSuccessContext): Promise<'continue' | 'abort'> {
  const {
    item,
    result,
    annotationCreation,
    capturedToken,
    capturedBookId,
    processed,
    syncedMutationIds,
    traceId,
    spanId,
    isTokenCurrent,
    isSessionCurrent,
  } = ctx;

  if (annotationCreation && result.annotation && capturedToken) {
    if (!isTokenCurrent()) {
      return 'abort';
    }

    const res = result.annotation;
    const canonicalEntry = buildCanonicalAnnotationEntry(res, capturedBookId, item.mutationId);

    await settleAnnotationCreation(item, canonicalEntry, capturedToken);
    processed.add(item.id);

    if (isSessionCurrent()) {
      const reader = useReaderStore.getState();
      const localId = `local-annotation-${item.mutationId}`;
      if (res.type === 'highlight') {
        reader.removeHighlight(localId);
        reader.addHighlight(res.item);
      } else {
        reader.updateComment(localId, { ...res.item });
      }
    }
  } else {
    await removeSyncQueueItem(item.id);
    processed.add(item.id);
    syncedMutationIds.add(item.mutationId);
    await markAsSynced(item.type, item.mutationId, result.progress);
  }

  if (item.type === 'progress') {
    const payload = item.payload as { bookId?: string };
    if (payload?.bookId) {
      clearResolvedConflicts(payload.bookId);
      if (payload.bookId === capturedBookId && result.progress) {
        const reader = useReaderStore.getState();
        reader.setProgress({
          ...reader.progress,
          revision: result.progress.revision,
          updatedAt: result.progress.updatedAt,
        });
      }
    }
  }

  logClientEvent({
    level: 'info',
    traceId,
    spanId,
    event: 'sync.item.success',
    metadata: { itemId: item.id, type: item.type },
  });
  return 'continue';
}
