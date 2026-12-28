import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useBookmarkHandlers } from './useBookmarkHandlers';
import { useReaderStore, useAuthStore } from '../../../stores';
import type { Bookmark } from '../../../stores';

const apiMock = vi.hoisted(() => ({
  apiRequest: vi.fn(),
}));

vi.mock('../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: apiMock.apiRequest,
}));

vi.mock('../../../lib/offline', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  saveAnnotation: vi.fn(() => Promise.resolve()),
  queueSync: vi.fn(() => Promise.resolve()),
  generateMutationId: vi.fn(() => 'mock-mutation-id'),
  getDB: vi.fn(() => Promise.resolve({ delete: vi.fn(() => Promise.resolve()) })),
}));

vi.mock('../../../lib/client-logger', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logClientEvent: vi.fn(),
}));

const bookmark: Bookmark = {
  id: 'bm-1',
  locator: { cfi: 'epubcfi(/6/2)' },
  label: 'Chapter 1',
  createdAt: '2026-01-01T00:00:00Z',
};

describe('useBookmarkHandlers.handleDeleteBookmark (F3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ sessionToken: 'test-token', bookId: 'book-1' });
    useReaderStore.setState({ bookmarks: [bookmark] });
  });

  it('removes the bookmark when the server delete succeeds', async () => {
    apiMock.apiRequest.mockResolvedValue({});
    const { result } = renderHook(() => useBookmarkHandlers());

    await act(async () => {
      await result.current.handleDeleteBookmark('bm-1');
    });

    expect(apiMock.apiRequest).toHaveBeenCalledWith(
      '/api/books/book-1/bookmarks/bm-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(useReaderStore.getState().bookmarks).toHaveLength(0);
  });

  it('restores the bookmark and rethrows when the server delete fails', async () => {
    apiMock.apiRequest.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useBookmarkHandlers());

    await act(async () => {
      await expect(result.current.handleDeleteBookmark('bm-1')).rejects.toThrow('network');
    });

    const bookmarks = useReaderStore.getState().bookmarks;
    expect(bookmarks).toHaveLength(1);
    expect(bookmarks[0]?.id).toBe('bm-1');
    expect(bookmarks[0]?.label).toBe('Chapter 1');
  });
});
