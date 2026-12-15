import { useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { matchBounded } from '@do-epub-studio/shared';
import { useAuthStore, useReaderStore } from '../../../stores';
import type { Bookmark, Comment, Highlight } from '../../../stores/reader';
import { apiRequest } from '../../../lib/api';
import { parseNotesMarkdown } from '../lib/export-notes-markdown';
import {
  NOTES_FORMAT_VERSION,
  NOTES_MIME_TYPE,
  type ExportedHighlight,
  type ExportedComment,
  type ExportedBookmark,
  type NotesExport,
} from '../lib/notes-types';
export type NotesExportFormat = 'markdown' | 'html' | 'epub';

/**
 * Deadline for the EPUB export request.
 *
 * The Worker validates the generated archive synchronously against the
 * EPUBCheck runner with a 130 s budget (`RUNNER_TIMEOUT_MS` in
 * `apps/worker/src/lib/epub-annotation-export.ts`) and only then returns bytes. The
 * client default of 15 s (`DEFAULT_TIMEOUT_MS` in `lib/api/core.ts`) aborts a
 * perfectly valid slow export, so this branch declares a deadline covering the
 * runner budget plus R2 read, packaging, and transfer. Markdown/HTML export
 * stays on the default deadline.
 */
export const EXPORT_EPUB_TIMEOUT_MS = 150_000;

export interface NotesImportResult {
  ok: boolean;
  highlights: Highlight[];
  comments: Comment[];
  bookmarks: Bookmark[];
  skipped: number;
  errors: string[];
}

function highlightToExported(h: Highlight): ExportedHighlight {
  return {
    type: 'highlight',
    id: h.id,
    selectedText: h.selectedText,
    color: h.color,
    note: h.note,
    createdAt: h.createdAt,
    updatedAt: h.updatedAt,
    locator: h.cfiRange
      ? { cfi: h.cfiRange, selectedText: h.selectedText, chapterRef: h.chapterRef ?? undefined }
      : null,
  };
}

function commentToExported(c: Comment): ExportedComment {
  return {
    type: 'comment',
    id: c.id,
    body: c.body,
    status: c.status,
    visibility: c.visibility,
    parentCommentId: c.parentCommentId,
    selectedText: c.selectedText,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    locator: c.cfiRange
      ? {
          cfi: c.cfiRange,
          selectedText: c.selectedText ?? undefined,
          chapterRef: c.chapterRef ?? undefined,
        }
      : null,
  };
}

function bookmarkToExported(b: Bookmark): ExportedBookmark {
  return {
    type: 'bookmark',
    id: b.id,
    label: b.label,
    createdAt: b.createdAt,
    updatedAt: b.createdAt,
    locator: b.locator,
  };
}

export function buildNotesExport(params: {
  bookTitle: string;
  bookId: string | null;
  highlights: Highlight[];
  comments: Comment[];
  bookmarks: Bookmark[];
}): NotesExport {
  const { bookTitle, bookId, highlights, comments, bookmarks } = params;
  return {
    format: 'do-epub-studio-notes',
    version: NOTES_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    bookTitle,
    bookId,
    annotations: [
      ...highlights.map(highlightToExported),
      ...comments.filter((c) => c.status !== 'deleted').map(commentToExported),
      ...bookmarks.map(bookmarkToExported),
    ],
  };
}

export function notesExportToMarkdown(payload: NotesExport): string {
  const header = [
    `# ${payload.bookTitle || 'Book'} - Exported Notes`,
    '',
    `<!-- format: ${payload.format} v${payload.version} -->`,
    `<!-- exportedAt: ${payload.exportedAt} -->`,
    payload.bookId ? `<!-- bookId: ${payload.bookId} -->` : '',
    '',
  ].filter(Boolean);

  const sections: string[] = [];
  const highlights = payload.annotations.filter(
    (a): a is ExportedHighlight => a.type === 'highlight',
  );
  const comments = payload.annotations.filter((a): a is ExportedComment => a.type === 'comment');
  const bookmarks = payload.annotations.filter((a): a is ExportedBookmark => a.type === 'bookmark');

  if (highlights.length > 0) {
    sections.push('## Highlights', '');
    sections.push(
      ...highlights.map((h) => {
        const cfi = h.locator?.cfi ? ` [${h.locator.cfi}]` : '';
        const chapter = h.locator?.chapterRef ? ` (${h.locator.chapterRef})` : '';
        const note = h.note ? ` — ${h.note}` : '';
        return `- "${h.selectedText}"${cfi}${chapter} (${h.color})${note}`;
      }),
      '',
    );
  }

  if (bookmarks.length > 0) {
    sections.push('## Bookmarks', '');
    sections.push(
      ...bookmarks.map((b) => {
        const cfi = b.locator.cfi ? ` [${b.locator.cfi}]` : '';
        const chapter = b.locator.chapterRef ? ` (${b.locator.chapterRef})` : '';
        const label = b.label ? ` — ${b.label}` : '';
        return `- ${b.locator.selectedText ?? 'Untitled'}${cfi}${chapter}${label}`;
      }),
      '',
    );
  }

  if (comments.length > 0) {
    sections.push('## Comments', '');
    sections.push(
      ...comments.map((c) => {
        const cfi = c.locator?.cfi ? ` [${c.locator.cfi}]` : '';
        const quote = c.selectedText
          ? ` — "${c.selectedText.slice(0, 80)}${c.selectedText.length > 80 ? '...' : ''}"`
          : '';
        return `- ${c.body}${cfi}${quote}`;
      }),
      '',
    );
  }

  if (sections.length === 0) {
    sections.push('_No annotations to export._', '');
  }

  return [...header, ...sections].join('\n');
}

function nowIso(): string {
  return new Date().toISOString();
}

function exportedToEntities(payload: NotesExport): {
  highlights: Highlight[];
  comments: Comment[];
  bookmarks: Bookmark[];
  skipped: number;
  errors: string[];
} {
  const highlights: Highlight[] = [];
  const comments: Comment[] = [];
  const bookmarks: Bookmark[] = [];
  let skipped = 0;
  const errors: string[] = [];
  const now = nowIso();

  for (const ann of payload.annotations) {
    try {
      switch (ann.type) {
        case 'highlight':
          highlights.push({
            id: ann.id,
            chapterRef: ann.locator?.chapterRef ?? null,
            cfiRange: ann.locator?.cfi ?? null,
            selectedText: ann.selectedText,
            note: ann.note,
            color: ann.color,
            createdAt: ann.createdAt || now,
            updatedAt: ann.updatedAt || now,
          });
          break;
        case 'comment':
          comments.push({
            id: ann.id,
            displayName: 'imported',
            isOwn: true,
            chapterRef: ann.locator?.chapterRef ?? null,
            cfiRange: ann.locator?.cfi ?? null,
            selectedText: ann.selectedText,
            body: ann.body,
            status: ann.status,
            visibility: ann.visibility,
            parentCommentId: ann.parentCommentId,
            createdAt: ann.createdAt || now,
            updatedAt: ann.updatedAt || now,
            resolvedAt: null,
          });
          break;
        case 'bookmark':
          if (!ann.locator.cfi && !ann.locator.selectedText) {
            skipped += 1;
            errors.push(`bookmark ${ann.id} has no locator (cfi or text)`);
            break;
          }
          bookmarks.push({
            id: ann.id,
            locator: ann.locator,
            label: ann.label,
            createdAt: ann.createdAt || now,
          });
          break;
        default: {
          skipped += 1;
          errors.push(`unknown annotation type: ${(ann as { type: string }).type}`);
          break;
        }
      }
    } catch (e) {
      skipped += 1;
      errors.push(`failed to import ${ann.type} ${ann.id}: ${(e as Error).message}`);
    }
  }

  return { highlights, comments, bookmarks, skipped, errors };
}

export function importNotesFromMarkdown(markdown: string): NotesImportResult {
  const payload = parseNotesMarkdown(markdown);
  if (!payload) {
    return {
      ok: false,
      highlights: [],
      comments: [],
      bookmarks: [],
      skipped: 0,
      errors: [
        'Unrecognized notes format — expected `<!-- format: do-epub-studio-notes v1 -->` header.',
      ],
    };
  }
  const entities = exportedToEntities(payload);
  return {
    ok: entities.errors.length === 0,
    ...entities,
  };
}

export type NotesMarkdownParseResult =
  | { ok: true; export: NotesExport }
  | { ok: false; reason: 'empty' | 'invalid_format' | 'unsupported_version' };

/**
 * Classified parse for the import preview (issue #1620): distinguishes an
 * empty file, an unrecognized format, and a future format version so the UI
 * can show a specific status message instead of one generic failure.
 */
export function parseNotesMarkdownResult(markdown: string): NotesMarkdownParseResult {
  if (markdown.trim().length === 0) return { ok: false, reason: 'empty' };
  const header = markdown.slice(0, 512);
  const versionMatch = matchBounded(
    /<!--\s*format:\s*do-epub-studio-notes\s+v(\d+)\s*-->/,
    header,
    header.length,
  );
  if (!versionMatch) return { ok: false, reason: 'invalid_format' };
  if (versionMatch[1] !== String(NOTES_FORMAT_VERSION)) {
    return { ok: false, reason: 'unsupported_version' };
  }
  const parsed = parseNotesMarkdown(markdown);
  return parsed ? { ok: true, export: parsed } : { ok: false, reason: 'invalid_format' };
}

export function parseExportFilename(
  bookTitle: string | null | undefined,
  format: NotesExportFormat = 'markdown',
): string {
  const safe = (bookTitle || 'notes').replace(/[\\/:*?"<>|]+/g, '_');
  if (format === 'epub') return `${safe}-annotated.epub`;
  return `${safe}-notes.${format === 'html' ? 'html' : 'md'}`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface UseExportNotesReturn {
  handleExportNotes: (
    bookTitle: string | null | undefined,
    format?: NotesExportFormat,
  ) => Promise<void>;
}

export function useExportNotes(): UseExportNotesReturn {
  const { highlights, comments, bookmarks } = useReaderStore(
    useShallow((s) => ({
      highlights: s.highlights,
      comments: s.comments,
      bookmarks: s.bookmarks,
    })),
  );
  const { bookId, sessionToken } = useAuthStore(
    useShallow((s) => ({ bookId: s.bookId, sessionToken: s.sessionToken })),
  );

  const handleExportNotes = useCallback(
    async (bookTitle: string | null | undefined, format: NotesExportFormat = 'markdown') => {
      if (format === 'markdown') {
        const payload = buildNotesExport({
          bookTitle: bookTitle ?? 'Book',
          bookId: null,
          highlights,
          comments,
          bookmarks,
        });
        downloadBlob(
          new Blob([notesExportToMarkdown(payload)], { type: NOTES_MIME_TYPE }),
          parseExportFilename(bookTitle),
        );
        return;
      }

      if (!bookId || !sessionToken) {
        throw new Error('An active reader session is required to export notes');
      }
      const endpoint = `/api/books/${encodeURIComponent(bookId)}/export?format=${format}`;

      if (format === 'epub') {
        const bytes = await apiRequest<ArrayBuffer>(endpoint, {
          token: sessionToken,
          responseType: 'arrayBuffer',
          timeoutMs: EXPORT_EPUB_TIMEOUT_MS,
        });
        downloadBlob(
          new Blob([bytes], { type: 'application/epub+zip' }),
          parseExportFilename(bookTitle, format),
        );
        return;
      }

      const htmlExport = await apiRequest<{ format: string; content: string }>(endpoint, {
        token: sessionToken,
      });
      if (htmlExport.format !== 'html' || typeof htmlExport.content !== 'string') {
        throw new Error('Invalid HTML export response');
      }
      downloadBlob(
        new Blob([htmlExport.content], { type: 'text/html;charset=utf-8' }),
        parseExportFilename(bookTitle, format),
      );
    },
    [bookId, sessionToken, highlights, comments, bookmarks],
  );

  return { handleExportNotes };
}
