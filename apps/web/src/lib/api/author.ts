import type { AuthorPublication } from '@do-epub-studio/shared';
import { apiRequest } from './core';

/**
 * Part C (issue #1544): Creator→Author round-trip endpoints.
 *
 * All three endpoints are authored book-scoped and follow the author API
 * conventions (Bearer token + `expectedVersion` optimistic concurrency).
 * The preview endpoint is non-mutating; the import and apply endpoints replace
 * the draft and can 409 with a `CONCURRENCY_CONFLICT` error.
 */

export interface ImportEpubData {
  bookId: string;
  draftVersion: number;
  publication: AuthorPublication;
  assetsCreated: number;
  assetsSkipped: number;
  chaptersImported: number;
  warnings: string[];
}

/** POST /api/author/books/:bookId/import-epub */
export async function importEpubFromPublished(
  bookId: string,
  expectedVersion: number,
  token?: string | null,
): Promise<ImportEpubData> {
  return apiRequest<ImportEpubData>(`/api/author/books/${encodeURIComponent(bookId)}/import-epub`, {
    method: 'POST',
    token: token ?? undefined,
    body: JSON.stringify({ expectedVersion }),
  });
}

export type ApplyFeedbackStatus =
  'exact' | 'fuzzy' | 'chapter-fallback' | 'unresolvable' | 'not-accepted';

export interface ApplyFeedbackPreviewItem {
  feedbackId: string;
  kind: 'suggestion' | 'comment';
  status: ApplyFeedbackStatus;
  chapterId: string | null;
  chapterTitle: string | null;
  beforeText: string | null;
  afterText: string | null;
  note: string | null;
}

export interface ApplyFeedbackPreviewData {
  draftVersion: number;
  items: ApplyFeedbackPreviewItem[];
}

export interface AppliedFeedbackEntry {
  feedbackId: string;
  status: ApplyFeedbackStatus;
  chapterId: string;
}

export interface SkippedFeedbackEntry {
  feedbackId: string;
  reason: string;
}

export interface ApplyFeedbackData {
  draftVersion: number;
  publication: AuthorPublication;
  applied: AppliedFeedbackEntry[];
  skipped: SkippedFeedbackEntry[];
}

/** POST /api/author/books/:bookId/apply-feedback/preview (non-mutating) */
export async function previewApplyFeedback(
  bookId: string,
  feedbackIds: string[],
  expectedVersion: number,
  token?: string | null,
): Promise<ApplyFeedbackPreviewData> {
  return apiRequest<ApplyFeedbackPreviewData>(
    `/api/author/books/${encodeURIComponent(bookId)}/apply-feedback/preview`,
    {
      method: 'POST',
      token: token ?? undefined,
      body: JSON.stringify({ feedbackIds, expectedVersion }),
    },
  );
}

/** POST /api/author/books/:bookId/apply-feedback */
export async function applyFeedback(
  bookId: string,
  feedbackIds: string[],
  expectedVersion: number,
  token?: string | null,
): Promise<ApplyFeedbackData> {
  return apiRequest<ApplyFeedbackData>(
    `/api/author/books/${encodeURIComponent(bookId)}/apply-feedback`,
    {
      method: 'POST',
      token: token ?? undefined,
      body: JSON.stringify({ feedbackIds, expectedVersion }),
    },
  );
}

/** Conflict detection shared by the author and creator surfaces (same shape as PUT /manuscript). */
export function isDraftConflict(error: unknown): boolean {
  if (error instanceof Error) {
    const annotated = error as Error & { code?: string; status?: number };
    if (annotated.code === 'CONCURRENCY_CONFLICT') return true;
    if (annotated.status === 409) return true;
    return (
      error.message.includes('CONCURRENCY_CONFLICT') || error.message.includes('another session')
    );
  }
  return false;
}
