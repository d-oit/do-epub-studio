import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAnnotationHandlers } from './useAnnotationHandlers';
import { useReaderStore, useAuthStore } from '../../../stores';
import type { Comment } from '../../../stores';

const annotationsApiMock = vi.hoisted(() => ({
  createComment: vi.fn(),
  updateComment: vi.fn(),
  createHighlight: vi.fn(),
  updateHighlight: vi.fn(),
  deleteHighlight: vi.fn(),
}));

vi.mock('../../../lib/api/annotations', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...annotationsApiMock,
}));

vi.mock('../../../lib/offline', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  saveAnnotation: vi.fn(() => Promise.resolve()),
  queueSync: vi.fn(() => Promise.resolve()),
  generateMutationId: vi.fn(() => 'mock-mutation-id'),
  persistAnnotationCreation: vi.fn(() => Promise.resolve()),
  syncAll: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../../lib/client-logger', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logClientEvent: vi.fn(),
}));

const comment: Comment = {
  id: 'comment-1',
  displayName: 'user',
  isOwn: true,
  chapterRef: 'chapter-1',
  cfiRange: 'epubcfi(/6/4!/2/2)',
  selectedText: 'Selected text',
  body: 'First comment',
  status: 'open',
  visibility: 'shared',
  parentCommentId: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  resolvedAt: null,
};

describe('useAnnotationHandlers mutation failures (F7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ sessionToken: 'test-token', bookId: 'book-1' });
    useReaderStore.setState({ comments: [comment], highlights: [] });
  });

  it('handleEditComment rethrows so the panel can surface the failure', async () => {
    annotationsApiMock.updateComment.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useAnnotationHandlers());

    await act(async () => {
      await expect(result.current.handleEditComment('comment-1', 'new text')).rejects.toThrow(
        'network',
      );
    });
    // The store is untouched on failure.
    expect(useReaderStore.getState().comments[0]?.body).toBe('First comment');
  });

  it('handleDeleteComment rethrows on failure', async () => {
    annotationsApiMock.updateComment.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useAnnotationHandlers());

    await act(async () => {
      await expect(result.current.handleDeleteComment('comment-1')).rejects.toThrow('network');
    });
    expect(useReaderStore.getState().comments[0]?.status).toBe('open');
  });

  it('handleResolveComment rethrows on failure', async () => {
    annotationsApiMock.updateComment.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useAnnotationHandlers());

    await act(async () => {
      await expect(result.current.handleResolveComment('comment-1')).rejects.toThrow('network');
    });
    expect(useReaderStore.getState().comments[0]?.status).toBe('open');
  });

  it('handleEditHighlight rethrows on failure', async () => {
    annotationsApiMock.updateHighlight.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useAnnotationHandlers());

    await act(async () => {
      await expect(result.current.handleEditHighlight('highlight-1', 'note')).rejects.toThrow(
        'network',
      );
    });
  });

  it('handleDeleteHighlight rethrows on failure', async () => {
    annotationsApiMock.deleteHighlight.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useAnnotationHandlers());

    await act(async () => {
      await expect(result.current.handleDeleteHighlight('highlight-1')).rejects.toThrow('network');
    });
  });
});
