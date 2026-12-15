import { useCallback } from 'react';
import { useAuthStore, useReaderStore } from '../../../stores';
import type { Bookmark, Comment, Highlight } from '../../../stores/reader';
import { parseNotesMarkdownResult } from './useExportNotes';
import {
  buildImportPreview,
  NOTES_IMPORT_MAX_FILE_BYTES,
  type ImportPreview,
} from '../lib/import-notes-preview';
import { persistAnnotationCreation } from '../../../lib/offline';
import type { AnnotationEntry } from '../../../lib/offline';
import { deterministicUuid } from '../../../lib/portability/identity';
import type { NotesExport } from '../lib/notes-types';

/**
 * Markdown notes import with a preview/apply split (issue #1620).
 *
 * `previewNotesFile` parses a file and classifies it against the live reader
 * state without writing anything. `confirmImport` re-checks the live state
 * (book, session, existing annotations) immediately before applying, writes
 * each item through the durable annotation path (`persistAnnotationCreation`,
 * which enqueues offline sync), and reports partial failures so a retry only
 * covers unapplied entries. An in-memory merge is never presented as saved.
 */

export type ImportParseFailureReason =
  'too_large' | 'empty' | 'invalid_format' | 'unsupported_version' | 'stale';

export type ImportPreviewResult =
  | { ok: false; reason: ImportParseFailureReason; errors: string[] }
  | { ok: true; preview: ImportPreview; parsed: NotesExport };

export interface ImportConfirmFailure {
  id: string;
  type: 'highlight' | 'comment' | 'bookmark';
  error: string;
}

export interface ImportConfirmResult {
  /** True when the session or book moved under the preview; nothing applied. */
  stale: boolean;
  applied: number;
  skippedUnchanged: number;
  failures: ImportConfirmFailure[];
}

async function previewParamsFromLiveState(parsed: NotesExport, currentBookId: string) {
  const state = useReaderStore.getState();
  const capabilities = useAuthStore.getState().capabilities;
  return {
    parsed,
    currentBookId,
    // Same portable identity the exporter writes (issue #1619): the file
    // binds to this book without exposing the raw id.
    currentBookIdentity: await deterministicUuid(`book:${currentBookId}`),
    highlights: state.highlights,
    comments: state.comments,
    bookmarks: state.bookmarks,
    permissions: {
      canHighlight: capabilities?.canHighlight ?? false,
      canComment: capabilities?.canComment ?? false,
      canBookmark: capabilities?.canBookmark ?? false,
    },
  };
}

function entryFromAnnotation(
  annotation: NotesExport['annotations'][number],
  bookId: string,
): AnnotationEntry | null {
  const cfi = annotation.locator?.cfi ?? '';
  if (!cfi) return null;
  const now = Date.now();
  const base = {
    id: `local-annotation-${crypto.randomUUID()}`,
    bookId,
    cfi,
    chapter: annotation.locator?.chapterRef ?? undefined,
    createdAt: now,
    updatedAt: now,
    synced: false,
    mutationId: crypto.randomUUID(),
  } satisfies Pick<
    AnnotationEntry,
    'id' | 'bookId' | 'cfi' | 'chapter' | 'createdAt' | 'updatedAt' | 'synced' | 'mutationId'
  >;

  switch (annotation.type) {
    case 'highlight':
      return {
        ...base,
        type: 'highlight',
        text: annotation.selectedText,
        comment: annotation.note ?? undefined,
        color: annotation.color,
      };
    case 'comment':
      // Imports stay internal: never publish automatically and never infer
      // shared visibility from a missing field (issue #1620).
      return {
        ...base,
        type: 'comment',
        text: annotation.selectedText ?? undefined,
        comment: annotation.body,
        status: 'open',
        visibility: 'internal',
        displayName: 'imported',
      };
    case 'bookmark':
      return {
        ...base,
        type: 'bookmark',
        text: annotation.locator.selectedText,
        comment: annotation.label ?? undefined,
      };
  }
}

export function useImportNotes(): {
  previewNotesFile: (file: File) => Promise<ImportPreviewResult>;
  confirmImport: (parsed: NotesExport) => Promise<ImportConfirmResult>;
} {
  const previewNotesFile = useCallback(async (file: File): Promise<ImportPreviewResult> => {
    const auth = useAuthStore.getState();
    const bookId = auth.bookId;
    const sessionToken = auth.sessionToken;
    if (!bookId || !sessionToken) {
      return { ok: false, reason: 'stale', errors: [] };
    }
    if (file.size > NOTES_IMPORT_MAX_FILE_BYTES) {
      return { ok: false, reason: 'too_large', errors: [] };
    }
    const text = await file.text();
    const after = useAuthStore.getState();
    if (after.bookId !== bookId || after.sessionToken !== sessionToken) {
      return { ok: false, reason: 'stale', errors: [] };
    }
    const parsed = await parseNotesMarkdownResult(text);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason, errors: [] };
    }
    if (parsed.export.annotations.length === 0) {
      return { ok: false, reason: 'empty', errors: [] };
    }
    const preview = buildImportPreview({
      ...(await previewParamsFromLiveState(parsed.export, bookId)),
      parsed: parsed.export,
    });
    return { ok: true, preview, parsed: parsed.export };
  }, []);

  const confirmImport = useCallback(async (parsed: NotesExport): Promise<ImportConfirmResult> => {
    const auth = useAuthStore.getState();
    const bookId = auth.bookId;
    const sessionToken = auth.sessionToken;
    if (!bookId || !sessionToken) {
      return { stale: true, applied: 0, skippedUnchanged: 0, failures: [] };
    }

    // Re-check live state immediately before applying: the preview may be
    // outdated if the user edited, navigated, or the session moved.
    const fresh = buildImportPreview({
      ...(await previewParamsFromLiveState(parsed, bookId)),
      parsed,
    });
    if (fresh.bookIdStatus === 'mismatch') {
      return { stale: true, applied: 0, skippedUnchanged: 0, failures: [] };
    }

    const state = useReaderStore.getState();
    let applied = 0;
    const failures: ImportConfirmFailure[] = [];

    for (const annotation of fresh.applicable) {
      const entry = entryFromAnnotation(annotation, bookId);
      if (!entry) continue;
      try {
        await persistAnnotationCreation(entry, sessionToken);
      } catch (err) {
        failures.push({ id: annotation.id, type: annotation.type, error: String(err) });
        continue;
      }
      const currentAuth = useAuthStore.getState();
      if (currentAuth.bookId !== bookId || currentAuth.sessionToken !== sessionToken) {
        return { stale: true, applied, skippedUnchanged: fresh.counts.unchanged, failures };
      }
      const nowIso = new Date().toISOString();
      if (annotation.type === 'highlight') {
        const entity: Highlight = {
          id: entry.id,
          chapterRef: annotation.locator?.chapterRef ?? null,
          cfiRange: entry.cfi,
          selectedText: annotation.selectedText,
          note: annotation.note,
          color: annotation.color,
          createdAt: nowIso,
          updatedAt: nowIso,
          syncState: 'pending',
        };
        state.addHighlight(entity);
      } else if (annotation.type === 'comment') {
        const entity: Comment = {
          id: entry.id,
          displayName: 'imported',
          isOwn: true,
          chapterRef: annotation.locator?.chapterRef ?? null,
          cfiRange: entry.cfi,
          selectedText: annotation.selectedText ?? null,
          body: annotation.body,
          status: 'open',
          visibility: 'internal',
          parentCommentId: annotation.parentCommentId,
          createdAt: nowIso,
          updatedAt: nowIso,
          resolvedAt: null,
        };
        state.addComment(entity);
      } else {
        const entity: Bookmark = {
          id: entry.id,
          locator: annotation.locator,
          label: annotation.label,
          createdAt: nowIso,
        };
        state.addBookmark(entity);
      }
      applied += 1;
    }

    return { stale: false, applied, skippedUnchanged: fresh.counts.unchanged, failures };
  }, []);

  return { previewNotesFile, confirmImport };
}
