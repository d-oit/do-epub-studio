import { api } from '../api';
import { useAuthStore } from '@/stores/auth';
import { createFeedback } from '../api/feedback';
import type { FeedbackKind, FeedbackCategory, FeedbackAnchor } from '../api/feedback';
import type { SyncQueueItem } from './db';
import { saveProgress, getUnsyncedProgress } from './db';
import { requireSessionToken } from './session';
import { deleteFeedbackDraftByMutation } from './feedback-drafts';
import { saveAnnotation, getUnsyncedAnnotations } from './annotation-mutations';
import { syncAnnotation, type AnnotationCreateResult } from './annotation-sync';
import {
  syncProgress,
  handleProgressConflict,
  type ProgressSyncResult,
  type SyncResult,
} from './progress-conflict';
import { logClientEvent } from '../client-logger';
import { getReadingActivityConsent } from '../reading-activity-consent';

export interface ReadingInsightSyncPayload {
  bookId: string;
  buckets: { date: string; activeMinutes: number; activePages: number }[];
  mutationId: string;
}

export async function syncReadingInsight(item: SyncQueueItem): Promise<void> {
  const payload = item.payload as ReadingInsightSyncPayload;
  // Same consent gate as the exit-path upload: a queued retry must not
  // outlive a refusal (withdrawal). The caller checks consent before
  // invoking this and keeps the item queued when it is not granted.
  if (getReadingActivityConsent() !== 'granted') return;
  const token = requireSessionToken();
  // The insights route is authenticated (`readerAuth`), so the replay must
  // carry the session token and must inspect the response: a raw `api.post`
  // resolves for any HTTP status, so a 401/403 would otherwise be recorded
  // as a successful sync and the queued item would be dropped.
  const response = await api.post(
    `/api/books/${payload.bookId}/insights/sync`,
    {
      bookId: payload.bookId,
      buckets: payload.buckets,
      mutationId: payload.mutationId,
    },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!response.ok) {
    const err = new Error(`Reading insight sync failed with status ${response.status}`);
    (err as Error & { status?: number }).status = response.status;
    throw err;
  }
}

export interface FeedbackSyncPayload {
  bookId: string;
  draftId: string;
  kind: FeedbackKind;
  category: FeedbackCategory;
  body: string;
  proposedText?: string;
  anchor: FeedbackAnchor;
  mutationId: string;
}

export async function syncFeedback(item: SyncQueueItem): Promise<void> {
  const payload = item.payload as FeedbackSyncPayload;
  const token = useAuthStore.getState().sessionToken ?? '';
  await createFeedback(
    payload.bookId,
    {
      kind: payload.kind,
      category: payload.category,
      body: payload.body,
      proposedText: payload.proposedText,
      anchor: payload.anchor,
      mutationId: payload.mutationId,
    },
    token,
  );
}

export type ItemSyncResult = SyncResult & {
  annotation?: AnnotationCreateResult;
  progress?: ProgressSyncResult;
  detail?: string;
  permanent?: boolean;
};

export async function syncItem(
  item: SyncQueueItem,
  traceId: string,
  spanId: string,
): Promise<ItemSyncResult> {
  try {
    let annotationResult: AnnotationCreateResult | undefined;
    let progressResult: ProgressSyncResult | undefined;
    if (item.type === 'progress') {
      if ((item.conflictReads ?? 0) > 0) {
        // Resumed conflict read (issue #1602): the conflicting PUT already
        // happened; only re-read remote state, never resend the write.
        return await handleProgressConflict(item, traceId, spanId);
      }
      progressResult = await syncProgress(item);
    } else if (item.type === 'annotation') {
      annotationResult = await syncAnnotation(item);
    } else if (item.type === 'reading-insight') {
      if (getReadingActivityConsent() !== 'granted') {
        return { success: false, error: 'consent_withheld' };
      }
      await syncReadingInsight(item);
    } else if (item.type === 'feedback') {
      await syncFeedback(item);
    } else {
      const raw: unknown = item;
      const label =
        typeof raw === 'object' && raw !== null && 'type' in raw && typeof raw.type === 'string'
          ? raw.type
          : 'unknown';
      throw new Error(`Unrecognized sync queue item type: ${label}`);
    }
    return { success: true, annotation: annotationResult, progress: progressResult };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown sync error';
    const status = (error as { status?: number }).status;

    // Check if annotation creation is rejected authoritatively by the server
    const isAnnotationCreation =
      item.type === 'annotation' &&
      item.payload &&
      typeof item.payload === 'object' &&
      (('action' in item.payload && (item.payload as { action?: string }).action === 'create') ||
        !('action' in item.payload));

    if (
      isAnnotationCreation &&
      (status === 400 || status === 403 || status === 409 || status === 413 || status === 422)
    ) {
      return { success: false, error: 'annotation_blocked', detail: message };
    }

    if (
      item.type === 'feedback' &&
      (status === 400 || status === 403 || status === 409 || status === 413 || status === 422)
    ) {
      return { success: false, error: 'feedback_blocked', detail: message };
    }

    if (status === 401) {
      return { success: false, error: 'session_expired', detail: message };
    }
    if (status === 403) {
      return { success: false, error: 'permission_revoked', detail: message };
    }
    if (status && status >= 400 && status < 500 && status !== 409 && status !== 429) {
      return { success: false, error: message, permanent: true };
    }
    if (message.includes('revoked')) {
      return { success: false, error: 'permission_revoked', detail: message };
    }

    if (status === 409 && item.type === 'progress') {
      return handleProgressConflict(item, traceId, spanId);
    }

    logClientEvent({
      level: 'error',
      traceId,
      spanId,
      event: 'sync.item.failed',
      metadata: { itemId: item.id, type: item.type },
      error: { name: error instanceof Error ? error.name : 'Error', message },
    });

    return { success: false, error: message };
  }
}

export async function markAsSynced(
  type: 'progress' | 'annotation' | 'reading-insight' | 'feedback',
  mutationId: string,
  progressResult?: ProgressSyncResult,
): Promise<void> {
  if (type === 'progress') {
    const unsynced = await getUnsyncedProgress();
    const entry = unsynced.find((e) => e.mutationId === mutationId);
    if (entry) {
      await saveProgress({
        ...entry,
        synced: true,
        baseRevision: progressResult?.revision ?? entry.baseRevision,
      });
    }
  } else if (type === 'annotation') {
    const unsynced = await getUnsyncedAnnotations();
    const entry = unsynced.find((e) => e.mutationId === mutationId);
    if (entry) {
      await saveAnnotation({ ...entry, synced: true });
    }
  } else if (type === 'feedback') {
    await deleteFeedbackDraftByMutation(mutationId);
  }
}
