import { v4 as uuidv4 } from 'uuid';
import {
  addToSyncQueue,
  getSyncQueue,
  removeSyncQueueItem,
  updateSyncQueueItem,
  type SyncQueueItem,
} from './db';
import { settleAnnotationCreation, failAnnotationCreation } from './annotation-mutations';
import { syncItem, markAsSynced, type FeedbackSyncPayload } from './sync-item';
import { useAuthStore } from '../../stores/auth';
import { useReaderStore } from '../../stores/reader';
import { markFeedbackDraft } from './feedback-drafts';
import { clearAllPermissions } from './permissions';
import { createTraceId, createSpanId } from '@do-epub-studio/shared';
import { logClientEvent } from '../client-logger';
import { clearResolvedConflicts } from './conflict-resolution';
import { MAX_RETRY_ATTEMPTS, calculateRetryDelay, minRetryDelayMs } from './sync-policy';
import { sortByMutationDependency } from './sync-order';
import { buildCanonicalAnnotationEntry } from './sync-canonical-entry';

let onPermissionRevoked: ((bookId: string) => void) | null = null;
let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
let drainPromise: Promise<void> | null = null;
let drainWakeRequested = false;

export function setPermissionRevokedCallback(callback: (bookId: string) => void): void {
  onPermissionRevoked = callback;
}

export function cancelPendingRetry(): void {
  if (retryTimeoutId !== null) {
    clearTimeout(retryTimeoutId);
    retryTimeoutId = null;
  }
}

export function resetDrainPromise(): void {
  drainPromise = null;
  drainWakeRequested = false;
}

export function generateMutationId(): string {
  return uuidv4();
}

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

function ensureDrain(): Promise<void> {
  if (drainPromise) {
    drainWakeRequested = true;
    return drainPromise;
  }
  const run = async (): Promise<void> => {
    if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks?.request) {
      await navigator.locks.request('offline-sync-queue', async () => {
        await attemptSync();
      });
    } else {
      await attemptSync();
    }
  };
  // A write committed while a pass is active records a wake (via the
  // drainPromise branch above); follow-up passes re-run inside THIS tracked
  // promise so every caller awaiting the drain — act() scopes in tests
  // included — also observes the deliveries. Only a wake recorded in the
  // microtask gap between the final wake check and this cleanup is left for
  // the next ensureDrain() caller to pick up.
  drainPromise = (async () => {
    await run();
    while (drainWakeRequested) {
      drainWakeRequested = false;
      await run();
    }
  })().finally(() => {
    drainPromise = null;
  });
  return drainPromise;
}

export async function syncAll(): Promise<void> {
  await ensureDrain();
}

function isCurrentSyncSession(sessionToken: string | null, bookId: string | null): boolean {
  const current = useAuthStore.getState();
  return current.sessionToken === sessionToken && current.bookId === bookId;
}

function isAnnotationCreation(item: SyncQueueItem): boolean {
  const payload = item.payload;
  if (item.type !== 'annotation' || typeof payload !== 'object' || payload === null) return false;
  return !('action' in payload) || payload.action === 'create';
}

async function persistTerminalFailure(
  item: SyncQueueItem,
  annotationCreation: boolean,
  sessionToken: string | null,
  bookId: string | null,
): Promise<void> {
  if (!isCurrentSyncSession(sessionToken, bookId)) return;

  const detail = item.error ?? 'Sync failed';
  item.error = detail;
  item.permanentError = true;

  if (annotationCreation && sessionToken) {
    await failAnnotationCreation(item, detail, sessionToken);
    const readerState = useReaderStore.getState();
    if (bookId && readerState.currentChapter !== null) {
      const localId = `local-annotation-${item.mutationId}`;
      readerState.updateHighlight(localId, { syncState: 'failed', syncError: detail });
      readerState.updateComment(localId, { syncState: 'failed', syncError: detail });
    }
    return;
  }

  await updateSyncQueueItem(item);
}

async function attemptSync(): Promise<void> {
  if (!navigator.onLine) return;

  const { sessionToken: capturedToken, bookId: capturedBookId } = useAuthStore.getState();
  const snapshot = await getSyncQueue();
  if (!isCurrentSyncSession(capturedToken, capturedBookId)) return;
  if (!snapshot || snapshot.length === 0) return;

  const sorted = sortByMutationDependency(snapshot);
  const processed = new Set<string>();

  for (const item of sorted) {
    if (!navigator.onLine) return;
    if (!isCurrentSyncSession(capturedToken, capturedBookId)) return;
    if (processed.has(item.id) || item.permanentError) continue;

    // Backoff gate: mid-pass wakes, online events, and SW messages can start
    // a pass while a retryably failed item's retry timer is still pending;
    // skip such items until the lower bound of their scheduled backoff has
    // elapsed, so an immediate re-drain cannot burn attempts into a
    // permanentError before the timer fires (PR #1610 review).
    if (
      item.attempts > 0 &&
      item.lastAttempt !== undefined &&
      Date.now() - item.lastAttempt < minRetryDelayMs(item.attempts)
    ) {
      continue;
    }

    const annotationCreation = isAnnotationCreation(item);
    if (item.attempts >= MAX_RETRY_ATTEMPTS) {
      await persistTerminalFailure(item, annotationCreation, capturedToken, capturedBookId);
      processed.add(item.id);
      logClientEvent({
        level: 'warn',
        traceId: createTraceId(),
        spanId: createSpanId(),
        event: 'sync.item.exceeded_max_retries',
        metadata: { itemId: item.id, type: item.type, attempts: item.attempts },
      });
      continue;
    }

    const traceId = createTraceId();
    const spanId = createSpanId();

    const result = await syncItem(item, traceId, spanId);
    if (!isCurrentSyncSession(capturedToken, capturedBookId)) return;

    if (result.success) {
      if (annotationCreation && result.annotation && capturedToken) {
        if (capturedToken !== useAuthStore.getState().sessionToken) {
          return;
        }

        const res = result.annotation;
        const canonicalEntry = buildCanonicalAnnotationEntry(res, capturedBookId, item.mutationId);

        await settleAnnotationCreation(item, canonicalEntry, capturedToken);
        processed.add(item.id);

        if (
          capturedToken === useAuthStore.getState().sessionToken &&
          capturedBookId === useAuthStore.getState().bookId
        ) {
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
    } else if (result.error === 'annotation_blocked') {
      if (capturedToken) {
        if (capturedToken !== useAuthStore.getState().sessionToken) {
          return;
        }
        const errorDetail = result.detail ?? 'Access denied';
        await failAnnotationCreation(item, errorDetail, capturedToken);
        processed.add(item.id);

        if (
          capturedToken === useAuthStore.getState().sessionToken &&
          capturedBookId === useAuthStore.getState().bookId
        ) {
          const reader = useReaderStore.getState();
          const localId = `local-annotation-${item.mutationId}`;
          reader.updateHighlight(localId, { syncState: 'failed', syncError: errorDetail });
          reader.updateComment(localId, { syncState: 'failed', syncError: errorDetail });
        }
      } else {
        await removeSyncQueueItem(item.id);
        processed.add(item.id);
      }
      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.annotation_blocked',
        metadata: { itemId: item.id, type: item.type },
      });
    } else if (result.error === 'feedback_blocked') {
      const payload = item.payload as { draftId?: string; bookId?: string };
      if (payload?.draftId) {
        await markFeedbackDraft(payload.draftId, 'blocked', result.detail);
      }
      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.feedback_blocked',
        metadata: { itemId: item.id, type: item.type },
      });
      await removeSyncQueueItem(item.id);
      processed.add(item.id);
    } else if (result.error === 'session_expired') {
      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.session_expired',
        metadata: { itemId: item.id, type: item.type },
      });
      await clearAllPermissions();
      item.error = result.detail ?? 'Session expired. Sign in to resume sync.';
      await updateSyncQueueItem(item);
      processed.add(item.id);
      return;
    } else if (result.error === 'permission_revoked') {
      logClientEvent({
        level: 'error',
        traceId,
        spanId,
        event: 'sync.permission_revoked',
        metadata: { itemId: item.id, type: item.type },
      });
      await clearAllPermissions();

      if (onPermissionRevoked) {
        const payload = item.payload as { bookId?: string };
        if (payload?.bookId) {
          onPermissionRevoked(payload.bookId);
        }
      }

      item.permanentError = true;
      item.error = result.detail ?? 'Permission revoked';
      await updateSyncQueueItem(item);
      processed.add(item.id);
    } else if (result.error === 'conflict_persist_failed') {
      item.permanentError = true;
      item.error =
        'Progress conflict could not be recorded locally; the original item remains available for export or retry.';
      await updateSyncQueueItem(item);
      processed.add(item.id);
      logClientEvent({
        level: 'error',
        traceId,
        spanId,
        event: 'sync.conflict_persist_failed',
        metadata: { itemId: item.id, type: item.type },
      });
    } else if (result.error === 'conflict_remote_unavailable') {
      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.conflict_remote_unavailable',
        metadata: { itemId: item.id, type: item.type },
      });
      processed.add(item.id);
    } else if (result.error === 'conflict_requires_manual_resolution') {
      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.conflict_manual_required',
        metadata: { itemId: item.id, type: item.type },
      });
      await removeSyncQueueItem(item.id);
      processed.add(item.id);
    } else if (result.permanent) {
      item.permanentError = true;
      item.error = result.error;
      await updateSyncQueueItem(item);
      processed.add(item.id);
      logClientEvent({
        level: 'error',
        traceId,
        spanId,
        event: 'sync.item.permanent_failure',
        metadata: { itemId: item.id, type: item.type, error: result.error },
      });
      continue;
    } else {
      if (capturedToken && capturedToken !== useAuthStore.getState().sessionToken) {
        return;
      }

      item.attempts++;
      item.lastAttempt = Date.now();
      item.error = result.error;

      if (item.attempts >= MAX_RETRY_ATTEMPTS) {
        await persistTerminalFailure(item, annotationCreation, capturedToken, capturedBookId);
        processed.add(item.id);
        logClientEvent({
          level: 'warn',
          traceId,
          spanId,
          event: 'sync.item.exceeded_max_retries',
          metadata: { itemId: item.id, type: item.type, attempts: item.attempts },
        });
        continue;
      }

      await updateSyncQueueItem(item);

      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.item.retry_scheduled',
        metadata: {
          itemId: item.id,
          type: item.type,
          attempt: item.attempts,
          error: result.error,
        },
      });

      const delay = calculateRetryDelay(item.attempts);
      cancelPendingRetry();
      retryTimeoutId = setTimeout(() => {
        retryTimeoutId = null;
        void ensureDrain();
      }, delay);
      return;
    }
  }
}

export function setupOnlineListener(): () => void {
  const handler = () => {
    if (navigator.onLine) {
      void ensureDrain();
    }
  };

  const swMessageHandler = (event: MessageEvent<{ type?: unknown }>) => {
    const data: unknown = event.data;
    if (
      typeof data === 'object' &&
      data !== null &&
      'type' in data &&
      data.type === 'SYNC_REQUESTED'
    ) {
      if (navigator.onLine) {
        void ensureDrain();
      }
    }
  };

  window.addEventListener('online', handler);
  window.addEventListener('offline', handler);

  const sw =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? navigator.serviceWorker
      : null;
  if (sw && typeof sw.addEventListener === 'function') {
    sw.addEventListener('message', swMessageHandler);
  }

  return () => {
    window.removeEventListener('online', handler);
    window.removeEventListener('offline', handler);
    if (sw && typeof sw.removeEventListener === 'function') {
      sw.removeEventListener('message', swMessageHandler);
    }
    cancelPendingRetry();
  };
}

export async function retrySyncItem(id: string): Promise<void> {
  const queue = await getSyncQueue();
  const item = queue.find((i) => i.id === id);
  if (!item) return;
  item.attempts = 0;
  item.permanentError = false;
  item.error = undefined;
  item.createdAt = Date.now();
  await updateSyncQueueItem(item);
  await syncAll();
}
