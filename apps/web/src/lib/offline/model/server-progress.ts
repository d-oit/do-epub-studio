/**
 * Reading-progress handlers for the in-memory offline sync server.
 *
 * They reproduce the D1-backed Hono route's contract: revision-conflict
 * detection, `dependsOnMutationId` local-mutation following, and a mirror of
 * the worker's `reading_progress_mutations` table for mutation_id replay.
 */
import { cfiLocator, errorBody, num, progressData, sleepNow, str } from './server-utils';
import type { ApplyResult, ServerProgressRow } from './types';

export interface ProgressStore {
  progress: ServerProgressRow | null;
  progressMutations: Map<string, ServerProgressRow>;
  nextId(prefix: string): string;
  beforeApply: ((path: string) => void) | null;
}

export function getProgress(store: ProgressStore): ApplyResult {
  if (!store.progress) {
    return {
      status: 200,
      body: {
        ok: true,
        data: { locator: null, progressPercent: 0, updatedAt: null, revision: 0 },
      },
      committed: false,
      replay: false,
    };
  }
  return {
    status: 200,
    body: { ok: true, data: progressData(store.progress) },
    committed: false,
    replay: false,
  };
}

export function putProgress(
  store: ProgressStore,
  body: Record<string, unknown> | null,
): ApplyResult {
  const mutationId = str(body, 'mutationId') ?? '';
  const replaySnapshot = store.progressMutations.get(mutationId);
  if (replaySnapshot) {
    return {
      status: 200,
      body: { ok: true, data: progressData(replaySnapshot) },
      committed: false,
      replay: true,
    };
  }
  if (store.progress && store.progress.mutationId === mutationId) {
    return {
      status: 200,
      body: { ok: true, data: progressData(store.progress) },
      committed: false,
      replay: true,
    };
  }
  const now = sleepNow();
  const baseRevision = num(body, 'baseRevision') ?? 0;
  const dependsOn = str(body, 'dependsOnMutationId');
  const locator = cfiLocator(body);
  const progressPercent = num(body, 'progressPercent') ?? 0;
  // Simulate the race window between the client's snapshot and this write:
  // the server state may move before the revision check runs.
  store.beforeApply?.('/api/books/book-1/progress');
  const existing = store.progress;
  if (existing) {
    const followsLocalMutation =
      dependsOn !== undefined &&
      dependsOn === existing.mutationId &&
      existing.revision > baseRevision;
    if (existing.revision !== baseRevision && !followsLocalMutation) {
      return {
        status: 409,
        body: errorBody('Reading progress changed on the server', 'PROGRESS_CONFLICT'),
        committed: false,
        replay: false,
        errorCode: 'PROGRESS_CONFLICT',
      };
    }
    existing.locator = locator;
    existing.progressPercent = progressPercent;
    existing.updatedAt = now;
    existing.revision += 1;
    existing.mutationId = mutationId;
    store.progressMutations.set(mutationId, { ...existing });
  } else {
    if (baseRevision !== 0 || dependsOn !== undefined) {
      return {
        status: 409,
        body: errorBody('Reading progress changed on the server', 'PROGRESS_CONFLICT'),
        committed: false,
        replay: false,
        errorCode: 'PROGRESS_CONFLICT',
      };
    }
    store.progress = {
      id: store.nextId('srv-pr'),
      bookId: 'book-1',
      userEmail: 'reader@example.com',
      locator,
      progressPercent,
      updatedAt: now,
      revision: 1,
      mutationId,
    };
    store.progressMutations.set(mutationId, { ...store.progress });
  }
  const applied = store.progressMutations.get(mutationId);
  if (!applied) {
    return {
      status: 409,
      body: errorBody('Reading progress changed on the server', 'PROGRESS_CONFLICT'),
      committed: false,
      replay: false,
      errorCode: 'PROGRESS_CONFLICT',
    };
  }
  return {
    status: 200,
    body: { ok: true, data: progressData(applied) },
    committed: true,
    replay: false,
  };
}
