import type { AnnotationLocator } from '@do-epub-studio/shared';

/**
 * Shared constants and types for the notes export/import feature.
 *
 * Extracted from `useExportNotes.ts` so that `export-notes-markdown.ts`
 * can import these without creating a circular dependency back to the
 * hook module. `NotesImportResult` stays in the hook because it depends
 * on store entity types (Highlight, Comment, Bookmark).
 */
export const NOTES_FORMAT_VERSION = 1 as const;
export const NOTES_MIME_TYPE = 'text/markdown' as const;

export const MAX_NOTES_TITLE_LENGTH = 200;
export const MAX_NOTES_IMPORT_BYTES = 2 * 1024 * 1024;

/**
 * What the human-readable Markdown format cannot restore on import:
 *
 * - Annotation ids are not serialized. Import regenerates stable
 *   content-derived ids (type + text + locator + book identity), so an
 *   unchanged re-import deduplicates against earlier imports, but a locally
 *   edited copy keeps its own edits and the original database id is lost.
 * - `createdAt`/`updatedAt` are reset to the import time.
 * - Comment `status` is reset to `open`, `visibility` to `shared`, and
 *   threading (`parentCommentId`) is lost.
 * - Comment quotes are truncated to 80 characters at export.
 *
 * Markdown files without a `bookId` comment are unbound: import treats them
 * as book-agnostic and cannot verify the target book. The export deliberately
 * omits `bookId` so a portable file shared outside the account leaks no
 * internal identity.
 */

export interface ExportedAnnotationBase {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExportedHighlight extends ExportedAnnotationBase {
  type: 'highlight';
  selectedText: string;
  color: string;
  note: string | null;
  locator: AnnotationLocator | null;
}

export interface ExportedComment extends ExportedAnnotationBase {
  type: 'comment';
  body: string;
  status: 'open' | 'resolved' | 'deleted';
  visibility: 'shared' | 'internal' | 'resolved';
  parentCommentId: string | null;
  selectedText: string | null;
  locator: AnnotationLocator | null;
}

export interface ExportedBookmark extends ExportedAnnotationBase {
  type: 'bookmark';
  label: string | null;
  locator: AnnotationLocator;
}

export type ExportedAnnotation = ExportedHighlight | ExportedComment | ExportedBookmark;

export interface NotesExport {
  format: 'do-epub-studio-notes';
  version: typeof NOTES_FORMAT_VERSION;
  exportedAt: string;
  bookTitle: string;
  bookId: string | null;
  annotations: ExportedAnnotation[];
  warnings?: string[];
  /** Number of records skipped during parsing (aggregated warnings carry the reasons). */
  skippedRecords?: number;
}
