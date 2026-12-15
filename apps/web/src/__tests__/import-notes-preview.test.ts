import { describe, it, expect } from 'vitest';
import { buildImportPreview } from '../features/reader/lib/import-notes-preview';
import type {
  NotesExport,
  ExportedHighlight,
  ExportedComment,
  ExportedBookmark,
} from '../features/reader/lib/notes-types';
import type { Bookmark, Comment, Highlight } from '../stores/reader';

function exportWith(
  annotations: (ExportedHighlight | ExportedComment | ExportedBookmark)[],
  bookId: string | null,
): NotesExport {
  return {
    format: 'do-epub-studio-notes',
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    bookTitle: 'Source Book',
    bookId,
    annotations,
  };
}

function highlight(overrides: Partial<ExportedHighlight> = {}): ExportedHighlight {
  return {
    type: 'highlight',
    id: 'h1',
    selectedText: 'quoted text',
    color: '#ffeb3b',
    note: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    locator: { cfi: 'epubcfi(/6/4)', selectedText: 'quoted text', chapterRef: 'ch-1' },
    ...overrides,
  };
}

function comment(overrides: Partial<ExportedComment> = {}): ExportedComment {
  return {
    type: 'comment',
    id: 'c1',
    body: 'a thought',
    status: 'open',
    visibility: 'shared',
    parentCommentId: null,
    selectedText: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    locator: { cfi: 'epubcfi(/6/4)', selectedText: undefined },
    ...overrides,
  };
}

function bookmark(overrides: Partial<ExportedBookmark> = {}): ExportedBookmark {
  return {
    type: 'bookmark',
    id: 'b1',
    label: 'mark',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    locator: { cfi: 'epubcfi(/6/6)', selectedText: 'mark' },
    ...overrides,
  };
}

const emptyExisting = {
  highlights: [] as Highlight[],
  comments: [] as Comment[],
  bookmarks: [] as Bookmark[],
};
const allPermissions = { canHighlight: true, canComment: true, canBookmark: true };

function build(parsed: NotesExport, overrides: Record<string, unknown> = {}) {
  return buildImportPreview({
    parsed,
    currentBookId: 'book-1',
    ...emptyExisting,
    permissions: allPermissions,
    ...overrides,
  });
}

describe('buildImportPreview (issue #1620)', () => {
  it('classifies anchored records as new when nothing exists', () => {
    const preview = build(exportWith([highlight(), comment(), bookmark()], 'book-1'));
    expect(preview.bookIdStatus).toBe('match');
    expect(preview.counts).toMatchObject({ total: 3, new: 3, unchanged: 0 });
    expect(preview.applicable).toHaveLength(3);
  });

  it('rejects every record when the file names a different book', () => {
    const preview = build(exportWith([highlight(), bookmark()], 'book-2'));
    expect(preview.bookIdStatus).toBe('mismatch');
    expect(preview.applicable).toHaveLength(0);
    expect(preview.counts.rejected).toBe(2);
    expect(preview.rejected.every((r) => r.reason === 'book_mismatch')).toBe(true);
  });

  it('flags files without book identity for explicit mapping', () => {
    const preview = build(exportWith([highlight()], null));
    expect(preview.bookIdStatus).toBe('unknown');
    expect(preview.requiresExplicitMapping).toBe(true);
  });

  it('marks identical records unchanged and keeps them out of the apply set', () => {
    const existing = {
      highlights: [
        {
          id: 'local-1',
          chapterRef: 'ch-1',
          cfiRange: 'epubcfi(/6/4)',
          selectedText: 'quoted text',
          note: null,
          color: '#ffeb3b',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        } as Highlight,
      ],
      comments: [],
      bookmarks: [],
    };
    const preview = build(exportWith([highlight()], 'book-1'), existing);
    expect(preview.counts.unchanged).toBe(1);
    expect(preview.applicable).toHaveLength(0);
  });

  it('classifies same-anchor different-content records as conflicting', () => {
    const existing = {
      highlights: [
        {
          id: 'local-1',
          chapterRef: 'ch-1',
          cfiRange: 'epubcfi(/6/4)',
          selectedText: 'quoted text',
          note: 'my edited note',
          color: '#ffeb3b',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        } as Highlight,
      ],
      comments: [],
      bookmarks: [],
    };
    const preview = build(exportWith([highlight({ note: 'imported note' })], 'book-1'), existing);
    expect(preview.counts.conflicting).toBe(1);
    expect(preview.conflicting[0]?.reason).toBe('existing_edits_kept');
    expect(preview.applicable).toHaveLength(0);
  });

  it('separates records without a usable anchor', () => {
    const preview = build(
      exportWith([highlight({ locator: null }), comment({ locator: null })], 'book-1'),
    );
    expect(preview.counts.unanchored).toBe(2);
    expect(preview.unanchored.every((u) => u.reason === 'no_cfi')).toBe(true);
    expect(preview.applicable).toHaveLength(0);
  });

  it('excludes records the grant does not cover, with a reason', () => {
    const preview = build(exportWith([highlight(), comment(), bookmark()], 'book-1'), {
      permissions: { canHighlight: true, canComment: false, canBookmark: false },
    });
    expect(preview.applicable).toHaveLength(1);
    expect(preview.counts.rejected).toBe(2);
    expect(preview.rejected.map((r) => r.reason)).toEqual(['no_permission', 'no_permission']);
  });

  it('reports per-type counts for a mixed file', () => {
    const preview = build(exportWith([highlight(), comment(), bookmark()], 'book-1'));
    expect(preview.counts).toMatchObject({ highlights: 1, comments: 1, bookmarks: 1 });
    expect(preview.sourceBookTitle).toBe('Source Book');
  });
});
