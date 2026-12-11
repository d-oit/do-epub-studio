import { useCallback, useState } from 'react';
import { apiRequest } from '../../../lib/api/core';
import {
  applyFeedback,
  isDraftConflict,
  previewApplyFeedback,
  type ApplyFeedbackData,
  type ApplyFeedbackPreviewItem,
} from '../../../lib/api/author';
import { useTranslation } from '../../../hooks/useTranslation';
import { useCreatorStore } from '../../../stores/creator-feedback';

/**
 * Creator→Author "Apply to draft" flow (issue #1544). Reads the author draft
 * version from the manuscript endpoint (the apply endpoints are author-scoped
 * and require optimistic concurrency), previews non-mutating, then applies on
 * confirmation. Applied items are marked resolved in the creator store.
 */
export function useApplyFeedback(bookId: string | undefined, sessionToken: string | null) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [items, setItems] = useState<ApplyFeedbackPreviewItem[]>([]);
  const [applied, setApplied] = useState<ApplyFeedbackData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);

  const fetchDraftVersion = useCallback(async (): Promise<number> => {
    const data = await apiRequest<{ draftVersion: number }>(
      `/api/author/books/${encodeURIComponent(bookId ?? '')}/manuscript`,
      { token: sessionToken ?? undefined },
    );
    return data.draftVersion;
  }, [bookId, sessionToken]);

  const openPreview = useCallback(
    async (feedbackIds: string[]) => {
      if (!bookId || !sessionToken || feedbackIds.length === 0) return;
      setError(null);
      setApplied(null);
      setItems([]);
      setIsOpen(true);
      try {
        const draftVersion = await fetchDraftVersion();
        const preview = await previewApplyFeedback(bookId, feedbackIds, draftVersion, sessionToken);
        setItems(preview.items);
      } catch (previewError) {
        setError(previewError instanceof Error ? previewError.message : String(previewError));
      }
    },
    [bookId, sessionToken, fetchDraftVersion],
  );

  const confirmApply = useCallback(async () => {
    if (!bookId || !sessionToken || items.length === 0) return;
    setIsApplying(true);
    setError(null);
    try {
      const draftVersion = await fetchDraftVersion();
      const result = await applyFeedback(
        bookId,
        items.map((item) => item.feedbackId),
        draftVersion,
        sessionToken,
      );
      setApplied(result);
      const store = useCreatorStore.getState();
      for (const entry of result.applied) {
        const existing = store.items.find((item) => item.id === entry.feedbackId);
        if (existing && existing.status !== 'resolved') {
          store.upsertItem({ ...existing, status: 'resolved' });
        }
      }
    } catch (applyError) {
      const message = applyError instanceof Error ? applyError.message : String(applyError);
      setError(isDraftConflict(applyError) ? t('creator.applyConflict') : message);
    } finally {
      setIsApplying(false);
    }
  }, [bookId, sessionToken, items, fetchDraftVersion, t]);

  const close = useCallback(() => {
    setIsOpen(false);
    setItems([]);
    setApplied(null);
    setError(null);
    setIsApplying(false);
  }, []);

  return { isOpen, items, applied, error, isApplying, openPreview, confirmApply, close };
}
