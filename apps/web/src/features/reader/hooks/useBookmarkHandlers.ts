import { useCallback } from 'react';
import { createTraceId } from '@do-epub-studio/shared';
import { useReaderStore, useAuthStore } from '../../../stores';
import type { Bookmark } from '../../../stores';
import { apiRequest } from '../../../lib/api';
import { logClientEvent } from '../../../lib/client-logger';
import { saveAnnotation, queueSync, generateMutationId, getDB } from '../../../lib/offline';
import { useOptimisticAnnotationStore } from './useOptimisticAnnotations';

interface TocItem {
  label: string;
  href: string;
}

interface UseBookmarkHandlersReturn {
  handleCreateBookmark: (
    currentChapterRef: React.MutableRefObject<string | null>,
    toc: TocItem[],
  ) => Promise<void>;
  handleDeleteBookmark: (bookmarkId: string) => Promise<void>;
}

/**
 * Remove a persisted bookmark annotation from IndexedDB by id. Missing keys
 * are a no-op, so this is safe when the bookmark was never persisted locally
 * (for example an online create whose local write failed).
 */
async function deleteLocalBookmark(bookmarkId: string): Promise<void> {
  const db = await getDB();
  await db.delete('annotations', bookmarkId);
}

export function useBookmarkHandlers(): UseBookmarkHandlersReturn {
  const sessionToken = useAuthStore((state) => state.sessionToken);
  const bookId = useAuthStore((state) => state.bookId);
  const addBookmark = useReaderStore((state) => state.addBookmark);
  const removeBookmark = useReaderStore((state) => state.removeBookmark);
  const { addOptimisticBookmark, removeOptimistic } = useOptimisticAnnotationStore();

  const handleCreateBookmark = useCallback(
    async (currentChapterRef: React.MutableRefObject<string | null>, toc: TocItem[]) => {
      if (!sessionToken || !bookId) return;

      const currentProgress = useReaderStore.getState().progress;
      if (!currentProgress?.locator?.cfi) return;

      const chapterName = currentChapterRef.current
        ? toc.find((item) => item.href === currentChapterRef.current)?.label || 'Unknown Chapter'
        : 'Unknown Chapter';

      const bookmark: Bookmark = {
        id: `bookmark-${Date.now()}`,
        locator: currentProgress.locator,
        label: chapterName,
        createdAt: new Date().toISOString(),
      };

      addOptimisticBookmark(bookmark);
      addBookmark(bookmark);

      if (navigator.onLine) {
        try {
          // A bookmark is a position, not a text range: send the CFI plus the
          // chapter when known, and never a fabricated `selectedText`.
          const chapterRef =
            currentChapterRef.current ?? currentProgress.locator.chapterRef ?? null;
          // `apiRequest` unwraps the `{ ok, data }` envelope, so the created
          // bookmark record is returned directly. Defensively fall back to the
          // optimistic id if the server omits one.
          const res = await apiRequest<{ id?: string }>(`/api/books/${bookId}/bookmarks`, {
            method: 'POST',
            body: JSON.stringify({
              locator: {
                cfi: currentProgress.locator.cfi,
                ...(chapterRef ? { chapterRef } : {}),
              },
              label: chapterName,
            }),
            token: sessionToken,
          });

          const mutationId = generateMutationId();
          await saveAnnotation({
            id: res.id ?? bookmark.id,
            bookId,
            type: 'bookmark',
            cfi: currentProgress.locator.cfi,
            text: chapterName,
            chapter: currentChapterRef.current ?? undefined,
            createdAt: Date.now(),
            synced: true,
            mutationId,
          });
        } catch (err) {
          removeOptimistic(bookmark.id, 'bookmark');
          removeBookmark(bookmark.id);
          throw err;
        }
        return;
      }

      try {
        const mutationId = generateMutationId();
        await saveAnnotation({
          id: bookmark.id,
          bookId,
          type: 'bookmark',
          cfi: currentProgress.locator.cfi,
          text: chapterName,
          chapter: currentChapterRef.current ?? undefined,
          createdAt: Date.now(),
          synced: false,
          mutationId,
        });
        await queueSync(
          'annotation',
          {
            bookId,
            annotation: {
              type: 'bookmark',
              cfi: currentProgress.locator.cfi,
              chapter: currentChapterRef.current ?? undefined,
              text: chapterName,
            },
          },
          mutationId,
        );
      } catch (err) {
        removeOptimistic(bookmark.id, 'bookmark');
        throw err;
      }
    },
    [sessionToken, bookId, addBookmark, removeBookmark, addOptimisticBookmark, removeOptimistic],
  );

  const handleDeleteBookmark = useCallback(
    async (bookmarkId: string): Promise<void> => {
      // F3: capture the bookmark before removing it so a failed server DELETE
      // can restore it instead of losing it silently.
      const bookmark = useReaderStore.getState().bookmarks.find((b) => b.id === bookmarkId) ?? null;
      removeBookmark(bookmarkId);
      removeOptimistic(bookmarkId, 'bookmark');

      if (navigator.onLine && sessionToken && bookId) {
        try {
          await apiRequest(`/api/books/${bookId}/bookmarks/${bookmarkId}`, {
            method: 'DELETE',
            token: sessionToken,
          });
        } catch (err) {
          if (bookmark) {
            addBookmark(bookmark);
          }
          const errorObj = err instanceof Error ? err : new Error(String(err));
          logClientEvent({
            level: 'error',
            traceId: createTraceId(),
            event: 'bookmark.delete_server_failed',
            metadata: { bookId, bookmarkId },
            error: { name: errorObj.name, message: errorObj.message, stack: errorObj.stack },
          });
          throw err;
        }
      }

      try {
        await deleteLocalBookmark(bookmarkId);
      } catch (err) {
        // The server copy is already gone at this point, so the bookmark stays
        // deleted; only the local row may linger until the next sync.
        const errorObj = err instanceof Error ? err : new Error(String(err));
        logClientEvent({
          level: 'error',
          traceId: createTraceId(),
          event: 'bookmark.delete_local_failed',
          metadata: { bookmarkId },
          error: { name: errorObj.name, message: errorObj.message, stack: errorObj.stack },
        });
      }
    },
    [removeBookmark, removeOptimistic, addBookmark, sessionToken, bookId],
  );

  return {
    handleCreateBookmark,
    handleDeleteBookmark,
  };
}
