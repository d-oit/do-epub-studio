import { useCallback, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAuthStore, useReaderStore } from '../../../stores';
import type { AnnotationInterchangeDocument } from '@do-epub-studio/schema';
import {
  buildAnnotationInterchange,
  mergeAnnotationInterchangeDocuments,
  parseAnnotationInterchange,
} from '../lib/annotation-interchange';
import {
  fetchAnnotationInterchange,
  saveAnnotationInterchange,
} from '../../../lib/api/annotation-interchange';

/**
 * Thrown when a draft JSON backup file cannot be accepted. The import UI maps
 * `code` to a localized message; any other failure shows the generic
 * import-failed message. Deliberately minimal (F6): only the code the new
 * inline alerts actually map — session/offline are UI gates, not error codes.
 */
export class InterchangeError extends Error {
  readonly code: 'invalid_format';

  constructor(code: 'invalid_format', options?: ErrorOptions) {
    super('The file is not a valid annotation backup.', options);
    this.name = 'InterchangeError';
    this.code = code;
  }
}

/**
 * Load-time hydration of the stored draft interchange document: fetched once
 * per book/session and merged into the reader store. This effect used to run
 * because the permanent AnnotationInterchangeBar mounted on every reader
 * screen; after F6 removed that bar, ReaderPage calls this hook directly so
 * the hydration behavior is unchanged. Returns the ref holding the stored
 * document so `useAnnotationInterchange` shares it with export/import.
 */
export function useAnnotationInterchangeHydration(bookId: string | null) {
  const token = useAuthStore((state) => state.sessionToken);
  const setHighlights = useReaderStore((state) => state.setHighlights);
  const setComments = useReaderStore((state) => state.setComments);
  const setBookmarks = useReaderStore((state) => state.setBookmarks);
  const storedDocument = useRef<AnnotationInterchangeDocument | null>(null);

  useEffect(() => {
    if (!bookId || !token) return;
    let active = true;
    void fetchAnnotationInterchange(bookId, token)
      .then((document) => {
        if (!active || !document) return;
        storedDocument.current = document;
        const parsed = parseAnnotationInterchange(JSON.stringify(document), bookId);
        setHighlights(mergeById(useReaderStore.getState().highlights, parsed.state.highlights));
        setComments(mergeById(useReaderStore.getState().comments, parsed.state.comments));
        setBookmarks(mergeById(useReaderStore.getState().bookmarks, parsed.state.bookmarks));
      })
      .catch(() => {
        /* The regular annotation APIs remain authoritative if profile storage is unavailable. */
      });
    return () => {
      active = false;
    };
  }, [bookId, token, setHighlights, setComments, setBookmarks]);

  return storedDocument;
}

export function useAnnotationInterchange(bookId: string | null, bookTitle: string | null) {
  // Renamed to *Ref: the value is a ref returned from the hydration hook, and
  // react-hooks/immutability only permits .current mutation on Ref-suffixed names.
  const storedDocumentRef = useAnnotationInterchangeHydration(bookId);
  const token = useAuthStore((state) => state.sessionToken);
  const { highlights, comments, bookmarks } = useReaderStore(
    useShallow((state) => ({
      highlights: state.highlights,
      comments: state.comments,
      bookmarks: state.bookmarks,
    })),
  );
  const setHighlights = useReaderStore((state) => state.setHighlights);
  const setComments = useReaderStore((state) => state.setComments);
  const setBookmarks = useReaderStore((state) => state.setBookmarks);

  const exportDraft = useCallback(() => {
    if (!bookId || !token) throw new Error('Sign in to export annotations');
    const payload =
      storedDocumentRef.current ??
      buildAnnotationInterchange({
        bookId,
        bookTitle: bookTitle ?? 'Book',
        state: { highlights, comments, bookmarks },
      });
    const text = JSON.stringify(payload, null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${(bookTitle || 'book').replace(/[\\/:*?"<>|]+/g, '_')}-annotations-1.0-draft.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [bookId, token, bookTitle, highlights, comments, bookmarks, storedDocumentRef]);

  const importDraft = useCallback(
    async (file: File) => {
      if (!bookId || !token) throw new Error('Sign in to import annotations');
      if (file.size > 1_000_000) throw new Error('Import exceeds the 1 MB limit');
      const text = await file.text();
      let parsed: ReturnType<typeof parseAnnotationInterchange>;
      try {
        parsed = parseAnnotationInterchange(text, bookId);
      } catch (cause) {
        // Any parse/validation failure means the file is not a usable backup;
        // the UI maps this code to a localized message (F6).
        throw new InterchangeError('invalid_format', { cause });
      }
      const { document: incoming, state } = parsed;
      const existing =
        storedDocumentRef.current ?? (await fetchAnnotationInterchange(bookId, token));
      const document = mergeAnnotationInterchangeDocuments(existing, incoming);
      await saveAnnotationInterchange(bookId, document, token);
      storedDocumentRef.current = document;
      setHighlights(mergeById(useReaderStore.getState().highlights, state.highlights));
      setComments(mergeById(useReaderStore.getState().comments, state.comments));
      setBookmarks(mergeById(useReaderStore.getState().bookmarks, state.bookmarks));
    },
    [bookId, token, setHighlights, setComments, setBookmarks, storedDocumentRef],
  );

  return { exportDraft, importDraft };
}

function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const records = new Map(existing.map((item) => [item.id, item]));
  for (const item of incoming) records.set(item.id, item);
  return Array.from(records.values());
}
