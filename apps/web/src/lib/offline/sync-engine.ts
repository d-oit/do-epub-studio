import { v4 as uuidv4 } from 'uuid';
import { getSyncQueue, removeSyncQueueItem, updateSyncQueueItem, type SyncQueueItem } from './db';
import { settleAnnotationCreation, failAnnotationCreation } from './annotation-mutations';
import { syncItem, markAsSynced } from './sync-item';
import { useAuthStore } from '../../stores/auth';
import { useReaderStore } from '../../stores/reader';
import { markFeedbackDraft } from './feedback-drafts';
import { clearAllPermissions } from './permissions';
import { createTraceId, createSpanId } from '@do-epub-studio/shared';
import { logClientEvent } from '../client-logger';
import { clearResolvedConflicts } from './conflict-resolution';
import {
  MAX_RETRY_ATTEMPTS,
  MAX_CONFLICT_READ_ATTEMPTS,
  calculateRetryDelay,
  calculateConflictReadDelay,
  minRetryDelayMs,
} from './sync-policy';
import { sortByMutationDependency } from './sync-order';
import { buildCanonicalAnnotationEntry } from './sync-canonical-entry';

let onPermissionRevoked: ((bookId: string) => void) | null = null;
let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
let retryTimerDeadline: number | null = null;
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
  retryTimerDeadline = null;
}

export function resetDrainPromise(): void {
  drainPromise = null;
  drainWakeRequested = false;
}

export function generateMutationId(): string {
  return uuidv4();
}

/**
 * One timer for the earliest pending retry deadline. A wake that would land
 * later than a pending timer's deadline is a no-op; an earlier deadline
 * replaces the pending timer.
 */
function scheduleRetryTimer(deadline: number): void {
  if (retryTimeoutId !== null) {
    if (retryTimerDeadline !== null && retryTimerDeadline <= deadline) return;
    clearTimeout(retryTimeoutId);
  }
  retryTimerDeadline = deadline;
  retryTimeoutId = setTimeout(
    () => {
      retryTimeoutId = null;
      retryTimerDeadline = null;
      void ensureDrain();
    },
    Math.max(0, deadline - Date.now()),
  );
}

export function ensureDrain(): Promise<void> {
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
  const queuedMutationIds = new Set(snapshot.map((item) => item.mutationId));
  const syncedMutationIds = new Set<string>();

  for (const item of sorted) {
    if (!navigator.onLine) return;
    if (!isCurrentSyncSession(capturedToken, capturedBookId)) return;
    if (processed.has(item.id) || item.permanentError) continue;

    // A conflict read that exhausted its own budget waits for a manual retry
    // (retrySyncItem resets the read counter); automatic wake-ups must not
    // re-read remote state on every pass.
    if (item.type === 'progress' && (item.conflictReads ?? 0) >= MAX_CONFLICT_READ_ATTEMPTS) {
      processed.add(item.id);
      continue;
    }

    // Persisted retry deadline: a not-yet-due item waits for its timer instead
    // of being re-attempted by unrelated wake-ups. Legacy rows without a
    // deadline keep the PR #1610 backoff gate: skip until the lower bound of
    // their scheduled backoff has elapsed so an immediate re-drain cannot burn
    // attempts into a permanentError before any timer fires.
    if (item.nextAttemptAt !== undefined) {
      if (item.nextAttemptAt > Date.now()) {
        scheduleRetryTimer(item.nextAttemptAt);
        continue;
      }
    } else if (
      item.attempts > 0 &&
      item.lastAttempt !== undefined &&
      Date.now() - item.lastAttempt < minRetryDelayMs(item.attempts)
    ) {
      continue;
    }

    // Hold a progress successor behind a predecessor that is still queued and
    // has not succeeded during this pass (failed or deferred).
    const dependsOn =
      typeof item.payload === 'object' &&
      item.payload !== null &&
      'dependsOnMutationId' in item.payload
        ? (item.payload as { dependsOnMutationId?: string }).dependsOnMutationId
        : undefined;
    if (dependsOn && queuedMutationIds.has(dependsOn) && !syncedMutationIds.has(dependsOn)) {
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
    } else if (result.error === 'consent_withheld') {
      processed.add(item.id);
      logClientEvent({
        level: 'info',
        traceId,
        spanId,
        event: 'sync.item.consent_withheld',
        metadata: { itemId: item.id, type: item.type },
      });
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
      // Conflict reads retry on their own counter and capped delay (issue
      // #1602): the queued write keeps attempts untouched and is never
      // resent — the next pass resumes with a GET-only conflict read.
      item.conflictReads = (item.conflictReads ?? 0) + 1;
      if (item.conflictReads < MAX_CONFLICT_READ_ATTEMPTS) {
        item.nextAttemptAt = Date.now() + calculateConflictReadDelay(item.conflictReads);
        await updateSyncQueueItem(item);
        scheduleRetryTimer(item.nextAttemptAt);
      } else {
        item.nextAttemptAt = undefined;
        item.error =
          'Remote progress stayed unavailable; resolve the conflict manually or retry the sync.';
        await updateSyncQueueItem(item);
        processed.add(item.id);
      }
      logClientEvent({
        level: 'warn',
        traceId,
        spanId,
        event: 'sync.conflict_remote_unavailable',
        metadata: { itemId: item.id, type: item.type, conflictReads: item.conflictReads },
      });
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

      item.nextAttemptAt = Date.now() + calculateRetryDelay(item.attempts);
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

      scheduleRetryTimer(item.nextAttemptAt);
      return;
    }
  }
}

export async function retrySyncItem(id: string): Promise<void> {
  const queue = await getSyncQueue();
  const item = queue.find((i) => i.id === id);
  if (!item) return;
  item.attempts = 0;
  item.conflictReads = 0;
  item.permanentError = false;
  item.error = undefined;
  item.nextAttemptAt = undefined;
  item.createdAt = Date.now();
  await updateSyncQueueItem(item);
  await syncAll();
}
