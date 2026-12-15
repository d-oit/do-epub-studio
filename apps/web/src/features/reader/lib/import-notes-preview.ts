import type { ExportedAnnotation, NotesExport } from './notes-types';
import type { Bookmark, Comment, Highlight } from '../../../stores/reader';

/**
 * Preview classification for a Markdown notes import (issue #1620).
 *
 * Pure and side-effect free: it compares a parsed `NotesExport` against the
 * live reader state and the current edition WITHOUT touching any store or
 * database, so the UI can show exactly what a confirm would do before
 * anything is written. Default policy: keep existing edits — only items
 * classified as `new` are applied on confirm; conflicts are listed and left
 * untouched.
 */

/**
 * Upper bound on the raw import file size in bytes, checked on `file.size`
 * before `file.text()` decodes it. The decoded string is separately re-checked
 * against the parser's character limit, so bytes and characters are never
 * compared against each other.
 */
export const NOTES_IMPORT_MAX_FILE_BYTES = 3 * 1024 * 1024;

export type ImportItemClassification = 'new' | 'unchanged' | 'conflicting' | 'unanchored';

export type ImportRejectionReason = 'book_mismatch' | 'no_permission' | 'unsupported';

export interface ImportPreviewItem {
  id: string;
  type: 'highlight' | 'comment' | 'bookmark';
  classification: ImportItemClassification;
  /** Short human-readable summary (selected text, body, or label). */
  summary: string;
  /** Present for `conflicting` and `unanchored` items. */
  reason: string | null;
}

export interface ImportPreviewRejection {
  id: string;
  type: string;
  reason: ImportRejectionReason;
}

export interface ImportPreviewCounts {
  total: number;
  highlights: number;
  comments: number;
  bookmarks: number;
  new: number;
  unchanged: number;
  conflicting: number;
  unanchored: number;
  rejected: number;
}

export interface ImportPreview {
  sourceBookTitle: string;
  /** Whether the file's book identity matches the current book. */
  bookIdStatus: 'match' | 'mismatch' | 'unknown';
  /**
   * True for legacy files with no book identity: applying them to the current
   * book is only allowed after an explicit user confirmation.
   */
  requiresExplicitMapping: boolean;
  counts: ImportPreviewCounts;
  /** Items applied on confirm: `new` items with a usable anchor + permission. */
  applicable: ExportedAnnotation[];
  conflicting: ImportPreviewItem[];
  unanchored: ImportPreviewItem[];
  rejected: ImportPreviewRejection[];
}

export interface ImportPreviewParams {
  parsed: NotesExport;
  currentBookId: string;
  /**
   * Portable identity of the current book (`deterministicUuid('book:<id>')`).
   * Files exported since #1619 carry this identity instead of the raw book
   * id, so it — not `currentBookId` — is the primary comparison basis.
   */
  currentBookIdentity: string | null;
  highlights: Highlight[];
  comments: Comment[];
  bookmarks: Bookmark[];
  /** Per-type write permissions from the current session grant. */
  permissions: { canHighlight: boolean; canComment: boolean; canBookmark: boolean };
}

function summaryOf(annotation: ExportedAnnotation): string {
  switch (annotation.type) {
    case 'highlight':
      return annotation.selectedText;
    case 'comment':
      return annotation.body;
    case 'bookmark':
      return annotation.label ?? annotation.locator.selectedText ?? '';
  }
}

type ExportedHighlightT = Extract<ExportedAnnotation, { type: 'highlight' }>;
type ExportedCommentT = Extract<ExportedAnnotation, { type: 'comment' }>;
type ExportedBookmarkT = Extract<ExportedAnnotation, { type: 'bookmark' }>;

function sameAnchor(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a === b);
}

function classifyHighlight(
  annotation: ExportedHighlightT,
  existing: Highlight[],
): {
  classification: ImportItemClassification;
  reason: string | null;
} {
  const locator = annotation.locator;
  if (!locator?.cfi) {
    return { classification: 'unanchored', reason: 'no_cfi' };
  }
  const anchored = existing.filter((h) => h.cfiRange === locator.cfi);
  if (anchored.length === 0) return { classification: 'new', reason: null };
  const identical = anchored.some(
    (h) =>
      h.selectedText === annotation.selectedText &&
      h.note === annotation.note &&
      h.color === annotation.color,
  );
  if (identical) return { classification: 'unchanged', reason: null };
  return { classification: 'conflicting', reason: 'existing_edits_kept' };
}

function classifyComment(
  annotation: ExportedCommentT,
  existing: Comment[],
): {
  classification: ImportItemClassification;
  reason: string | null;
} {
  const locator = annotation.locator;
  if (!locator?.cfi) {
    return { classification: 'unanchored', reason: 'no_cfi' };
  }
  const anchored = existing.filter((c) => c.cfiRange === locator.cfi);
  if (anchored.length === 0) return { classification: 'new', reason: null };
  const identical = anchored.some((c) => c.body === annotation.body);
  if (identical) return { classification: 'unchanged', reason: null };
  return { classification: 'conflicting', reason: 'existing_edits_kept' };
}

function classifyBookmark(
  annotation: ExportedBookmarkT,
  existing: Bookmark[],
): {
  classification: ImportItemClassification;
  reason: string | null;
} {
  const cfi = annotation.locator.cfi;
  if (!cfi) {
    return { classification: 'unanchored', reason: 'no_cfi' };
  }
  const anchored = existing.some((b) => sameAnchor(b.locator.cfi, cfi));
  if (anchored) return { classification: 'unchanged', reason: null };
  return { classification: 'new', reason: null };
}

function hasPermission(
  annotation: ExportedAnnotation,
  permissions: ImportPreviewParams['permissions'],
): boolean {
  switch (annotation.type) {
    case 'highlight':
      return permissions.canHighlight;
    case 'comment':
      return permissions.canComment;
    case 'bookmark':
      return permissions.canBookmark;
  }
}

/**
 * Build the preview. When the file names a different book, every record is
 * rejected with `book_mismatch`. Files without book identity are classified
 * as `unknown` and require the user's explicit mapping confirmation before
 * `applicable` may be applied.
 */
export function buildImportPreview(params: ImportPreviewParams): ImportPreview {
  const {
    parsed,
    currentBookId,
    currentBookIdentity,
    highlights,
    comments,
    bookmarks,
    permissions,
  } = params;

  // Files exported since #1619 carry a `bookIdentity` UUID (never the raw
  // book id); when present it is authoritative. Files without one are legacy
  // and still match on the raw `bookId`.
  const bookIdStatus =
    parsed.bookIdentity != null
      ? parsed.bookIdentity === currentBookIdentity
        ? 'match'
        : 'mismatch'
      : parsed.bookId == null
        ? 'unknown'
        : parsed.bookId === currentBookId
          ? 'match'
          : 'mismatch';

  const counts: ImportPreviewCounts = {
    total: parsed.annotations.length,
    highlights: 0,
    comments: 0,
    bookmarks: 0,
    new: 0,
    unchanged: 0,
    conflicting: 0,
    unanchored: 0,
    rejected: 0,
  };
  const applicable: ExportedAnnotation[] = [];
  const conflicting: ImportPreviewItem[] = [];
  const unanchored: ImportPreviewItem[] = [];
  const rejected: ImportPreviewRejection[] = [];

  const typeCountKey = {
    highlight: 'highlights',
    comment: 'comments',
    bookmark: 'bookmarks',
  } as const;

  for (const annotation of parsed.annotations) {
    counts[typeCountKey[annotation.type]] += 1;

    if (bookIdStatus === 'mismatch') {
      counts.rejected += 1;
      rejected.push({ id: annotation.id, type: annotation.type, reason: 'book_mismatch' });
      continue;
    }
    if (!hasPermission(annotation, permissions)) {
      counts.rejected += 1;
      rejected.push({ id: annotation.id, type: annotation.type, reason: 'no_permission' });
      continue;
    }

    const outcome =
      annotation.type === 'highlight'
        ? classifyHighlight(annotation, highlights)
        : annotation.type === 'comment'
          ? classifyComment(annotation, comments)
          : classifyBookmark(annotation, bookmarks);

    if (outcome.classification === 'unchanged') {
      counts.unchanged += 1;
      continue;
    }
    if (outcome.classification === 'conflicting') {
      counts.conflicting += 1;
      conflicting.push({
        id: annotation.id,
        type: annotation.type,
        classification: 'conflicting',
        summary: summaryOf(annotation),
        reason: outcome.reason,
      });
      continue;
    }
    if (outcome.classification === 'unanchored') {
      counts.unanchored += 1;
      unanchored.push({
        id: annotation.id,
        type: annotation.type,
        classification: 'unanchored',
        summary: summaryOf(annotation),
        reason: outcome.reason,
      });
      continue;
    }
    counts.new += 1;
    applicable.push(annotation);
  }

  return {
    sourceBookTitle: parsed.bookTitle,
    bookIdStatus,
    requiresExplicitMapping: bookIdStatus === 'unknown',
    counts,
    applicable,
    conflicting,
    unanchored,
    rejected,
  };
}
