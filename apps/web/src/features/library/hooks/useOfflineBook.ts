import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import { useAuthStore } from '../../../stores/auth';
import { saveBookFile } from '../../../lib/offline/db';
import { downloadBookForOffline, OfflineDownloadError } from '../../../lib/offline/download';
import { deleteDownloadCaches, getCacheStorage } from '../../../lib/offline/cache';
import { getManifest, removeManifest } from '../../../lib/offline/manifest-store';
import { isBookOfflineReady } from '../../../lib/offline/offline-state';

/**
 * Per-book offline download state (issue #1485).
 *
 * The UI may only claim a book is available offline when `isBookOfflineReady`
 * returns true (complete + verified manifest with every resource present):
 * `ready` below is derived from that check, never from the manifest alone.
 */

export type OfflineBookStatus =
  | { kind: 'not-downloaded' }
  | { kind: 'downloading'; percent: number | null }
  | { kind: 'ready' }
  | { kind: 'failed'; message?: string };

export function useOfflineBook(bookId: string | undefined) {
  const sessionToken = useAuthStore((state) => state.sessionToken);
  const [status, setStatus] = useState<OfflineBookStatus>({ kind: 'not-downloaded' });
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const activeDownloadRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeDownloadRef.current?.abort();
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!bookId || !mountedRef.current) return;
    const manifest = await getManifest(bookId);
    if (manifest && manifest.state === 'complete') {
      const ready = await isBookOfflineReady(bookId);
      if (mountedRef.current) {
        setStatus(ready ? { kind: 'ready' } : { kind: 'failed', message: 'corrupt' });
      }
      return;
    }
    if (manifest && manifest.state === 'staging') {
      if (mountedRef.current) setStatus({ kind: 'downloading', percent: null });
      return;
    }
    if (manifest && manifest.state === 'failed') {
      if (mountedRef.current) {
        setStatus({ kind: 'failed', message: manifest.failure?.message });
      }
      return;
    }
    if (mountedRef.current) setStatus({ kind: 'not-downloaded' });
  }, [bookId]);

  useEffect(() => {
    void refresh();
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  const download = useCallback(async () => {
    if (!bookId || !sessionToken || busy) return;
    const controller = new AbortController();
    const capturedToken = sessionToken;
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (state.sessionToken !== capturedToken) controller.abort();
    });
    activeDownloadRef.current = controller;
    if (useAuthStore.getState().sessionToken !== capturedToken) controller.abort();
    setBusy(true);
    setStatus({ kind: 'downloading', percent: null });

    try {
      if (controller.signal.aborted) {
        await refresh();
        return;
      }
      await downloadBookForOffline({
        bookId,
        signal: controller.signal,
        resolveFileUrl: async () => {
          const data = await apiRequest<{ url: string; fileId?: string; fileSize?: number }>(
            `/api/books/${bookId}/file-url`,
            {
              method: 'POST',
              token: capturedToken,
              body: JSON.stringify({}),
              signal: controller.signal,
            },
          );
          controller.signal.throwIfAborted();
          if (useAuthStore.getState().sessionToken !== capturedToken) {
            controller.abort();
            controller.signal.throwIfAborted();
          }
          // A complete package needs this encrypted URL for its first offline
          // reader launch, so persist it before the downloader can publish.
          await saveBookFile({
            bookId,
            url: data.url,
            fileId: data.fileId ?? null,
            cachedAt: Date.now(),
          });
          return { url: data.url, fileId: data.fileId, fileSize: data.fileSize };
        },
        onProgress: (received, total) => {
          if (mountedRef.current && total > 0) {
            setStatus({ kind: 'downloading', percent: Math.round((received / total) * 100) });
          }
        },
      });
      await refresh();
    } catch (error) {
      const message = error instanceof OfflineDownloadError ? error.message : undefined;
      if (mountedRef.current) {
        setStatus({ kind: 'failed', message });
      }
      await refresh();
    } finally {
      unsubscribe();
      if (activeDownloadRef.current === controller) activeDownloadRef.current = null;
      if (mountedRef.current) setBusy(false);
    }
  }, [bookId, sessionToken, busy, refresh]);

  const remove = useCallback(async () => {
    if (!bookId || busy) return;
    setBusy(true);
    try {
      const manifest = await getManifest(bookId);
      if (!manifest || manifest.state !== 'complete') {
        await refresh();
        return;
      }
      const removed = await removeManifest(bookId, manifest.attemptId);
      if (!removed) {
        await refresh();
        return;
      }
      const cacheStorage = getCacheStorage();
      if (!cacheStorage) {
        await refresh();
        return;
      }
      try {
        await deleteDownloadCaches(cacheStorage, manifest);
        if (mountedRef.current) setStatus({ kind: 'not-downloaded' });
      } catch {
        await refresh();
      }
    } catch {
      await refresh();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [bookId, busy, refresh]);

  return { status, busy, download, remove, refresh };
}
