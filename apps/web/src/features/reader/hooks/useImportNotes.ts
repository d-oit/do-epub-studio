import { useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useReaderStore } from '../../../stores';
import { importNotesFromMarkdown, type NotesImportResult } from './useExportNotes';
import { MAX_NOTES_IMPORT_BYTES } from '../lib/notes-types';

const EMPTY_RESULT: NotesImportResult = {
  ok: false,
  highlights: [],
  comments: [],
  bookmarks: [],
  skipped: 0,
  errors: [],
};

interface UseImportNotesReturn {
  handleImportNotes: (file: File) => Promise<NotesImportResult>;
}

export function useImportNotes(): UseImportNotesReturn {
  const setHighlights = useReaderStore((s) => s.setHighlights);
  const setComments = useReaderStore((s) => s.setComments);
  const setBookmarks = useReaderStore((s) => s.setBookmarks);
  const { highlights, comments, bookmarks } = useReaderStore(
    useShallow((s) => ({
      highlights: s.highlights,
      comments: s.comments,
      bookmarks: s.bookmarks,
    })),
  );

  const handleImportNotes = useCallback(
    async (file: File): Promise<NotesImportResult> => {
      if (file.size > MAX_NOTES_IMPORT_BYTES) {
        return {
          ...EMPTY_RESULT,
          errors: [`Import file exceeds the ${MAX_NOTES_IMPORT_BYTES} byte limit.`],
        };
      }
      const text = await file.text();
      const result = importNotesFromMarkdown(text);
      if (
        !result.ok &&
        result.highlights.length + result.comments.length + result.bookmarks.length === 0
      ) {
        return result;
      }

      const mergedHighlights = mergeById(highlights, result.highlights);
      const mergedComments = mergeById(comments, result.comments);
      const mergedBookmarks = mergeById(bookmarks, result.bookmarks);
      setHighlights(mergedHighlights);
      setComments(mergedComments);
      setBookmarks(mergedBookmarks);
      return { ...result, ok: true };
    },
    [highlights, comments, bookmarks, setHighlights, setComments, setBookmarks],
  );

  return { handleImportNotes };
}

export function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const merged = [...existing];
  const known = new Set(merged.map((item) => item.id));
  for (const item of incoming) {
    if (!known.has(item.id)) {
      merged.push(item);
      known.add(item.id);
    }
  }
  return merged;
}
