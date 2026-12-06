import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useApplyFeedback } from './useApplyFeedback';

const mocks = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  applyFeedback: vi.fn(),
  previewApplyFeedback: vi.fn(),
  upsertItem: vi.fn(),
  items: [{ id: 'feedback-1', status: 'accepted' }],
}));

vi.mock('../../../lib/api/core', () => ({ apiRequest: mocks.apiRequest }));
vi.mock('../../../lib/api/author', () => ({
  applyFeedback: mocks.applyFeedback,
  isDraftConflict: (error: unknown) =>
    error instanceof Error && (error as Error & { status?: number }).status === 409,
  previewApplyFeedback: mocks.previewApplyFeedback,
}));
vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../../stores/creator-feedback', () => ({
  useCreatorStore: {
    getState: () => ({ items: mocks.items, upsertItem: mocks.upsertItem }),
  },
}));

describe('useApplyFeedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiRequest.mockResolvedValue({ draftVersion: 3 });
    mocks.previewApplyFeedback.mockResolvedValue({
      draftVersion: 3,
      items: [
        {
          feedbackId: 'feedback-1',
          kind: 'suggestion',
          status: 'exact',
          chapterId: 'chapter-1',
          chapterTitle: 'Chapter 1',
          beforeText: 'old',
          afterText: 'new',
          note: null,
        },
      ],
    });
    mocks.applyFeedback.mockResolvedValue({
      draftVersion: 4,
      publication: {
        title: 'Book',
        creators: [],
        language: 'en',
        stylesheetAssetIds: [],
        chapters: [],
      },
      applied: [{ feedbackId: 'feedback-1', status: 'exact', chapterId: 'chapter-1' }],
      skipped: [],
    });
  });

  it('applies using the exact draft version returned by preview', async () => {
    const { result } = renderHook(() => useApplyFeedback('book-1', 'session-token'));

    await act(async () => {
      await result.current.openPreview(['feedback-1']);
    });
    expect(result.current.canApply).toBe(true);
    expect(mocks.previewApplyFeedback).toHaveBeenCalledWith(
      'book-1',
      ['feedback-1'],
      3,
      'session-token',
    );

    await act(async () => {
      await result.current.confirmApply();
    });
    expect(mocks.applyFeedback).toHaveBeenCalledWith('book-1', ['feedback-1'], 3, 'session-token');
    expect(mocks.apiRequest).toHaveBeenCalledTimes(1);
    expect(mocks.upsertItem).not.toHaveBeenCalled();
    act(() => {
      result.current.close();
    });
    expect(mocks.upsertItem).toHaveBeenCalledWith({ id: 'feedback-1', status: 'resolved' });
  });

  it('invalidates preview confirmation after a concurrency conflict', async () => {
    mocks.applyFeedback.mockRejectedValueOnce(Object.assign(new Error('stale'), { status: 409 }));
    const { result } = renderHook(() => useApplyFeedback('book-1', 'session-token'));

    await act(async () => {
      await result.current.openPreview(['feedback-1']);
    });
    await act(async () => {
      await result.current.confirmApply();
    });

    expect(result.current.error).toBe('creator.applyConflict');
    expect(result.current.canApply).toBe(false);
  });
});
