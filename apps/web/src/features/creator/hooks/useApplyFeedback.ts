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
 * Creator→Author "Apply to draft" flow (issue #1544). The confirmed apply must
 * use the version that was previewed, not a freshly fetched version.
 */
export function useApplyFeedback(bookId: string | undefined, sessionToken: string | null) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [items, setItems] = useState<ApplyFeedbackPreviewItem[]>([]);
  const [previewVersion, setPreviewVersion] = useState<number | null>(null);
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
      setPreviewVersion(null);
      setIsOpen(true);
      try {
        const draftVersion = await fetchDraftVersion();
        const preview = await previewApplyFeedback(bookId, feedbackIds, draftVersion, sessionToken);
        setItems(preview.items);
        setPreviewVersion(preview.draftVersion);
      } catch (previewError) {
        setError(
          isDraftConflict(previewError)
            ? t('creator.applyConflict')
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      }
    },
    [bookId, sessionToken, fetchDraftVersion, t],
  );

  const canApply =
    previewVersion !== null &&
    items.some(
      (item) => item.kind === 'suggestion' && (item.status === 'exact' || item.status === 'fuzzy'),
    );

  const confirmApply = useCallback(async () => {
    if (!bookId || !sessionToken || previewVersion === null || !canApply) return;
    setIsApplying(true);
    setError(null);
    try {
      const result = await applyFeedback(
        bookId,
        items.map((item) => item.feedbackId),
        previewVersion,
        sessionToken,
      );
      setApplied(result);
    } catch (applyError) {
      const conflict = isDraftConflict(applyError);
      setError(
        conflict
          ? t('creator.applyConflict')
          : applyError instanceof Error
            ? applyError.message
            : String(applyError),
      );
      if (conflict) setPreviewVersion(null);
    } finally {
      setIsApplying(false);
    }
  }, [bookId, sessionToken, items, previewVersion, canApply, t]);

  const close = useCallback(() => {
    if (applied) {
      const store = useCreatorStore.getState();
      for (const entry of applied.applied) {
        const existing = store.items.find((item) => item.id === entry.feedbackId);
        if (existing && existing.status !== 'resolved') {
          store.upsertItem({ ...existing, status: 'resolved' });
        }
      }
    }
    setIsOpen(false);
    setItems([]);
    setPreviewVersion(null);
    setApplied(null);
    setError(null);
    setIsApplying(false);
  }, [applied]);

  return { isOpen, items, applied, error, isApplying, canApply, openPreview, confirmApply, close };
}
