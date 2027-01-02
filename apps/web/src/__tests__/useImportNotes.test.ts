import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useImportNotes } from '../features/reader/hooks/useImportNotes';
import type { ImportConfirmResult } from '../features/reader/hooks/useImportNotes';
import type { NotesExport } from '../features/reader/lib/notes-types';
import { NOTES_IMPORT_MAX_FILE_BYTES } from '../features/reader/lib/import-notes-preview';
import type * as offline from '../lib/offline';

const mockPersist = vi.fn();

vi.mock('../lib/offline', async () => {
  const actual = await vi.importActual<typeof offline>('../lib/offline');
  return { ...actual, persistAnnotationCreation: (...args: unknown[]) => mockPersist(...args) };
});

interface AuthStateShape {
  bookId: string | null;
  sessionToken: string | null;
  capabilities: { canHighlight: boolean; canComment: boolean; canBookmark: boolean } | null;
}

let authState: AuthStateShape;

const readerState = {
  highlights: [] as unknown[],
  comments: [] as unknown[],
  bookmarks: [] as unknown[],
  addHighlight: vi.fn(),
  addComment: vi.fn(),
  addBookmark: vi.fn(),
};

vi.mock('../stores', () => ({
  useAuthStore: Object.assign(
    vi.fn((selector: (s: AuthStateShape) => unknown) => selector(authState)),
    {
      getState: () => authState,
    },
  ),
  useReaderStore: Object.assign(
    vi.fn((selector: (s: typeof readerState) => unknown) => selector(readerState)),
    { getState: () => readerState },
  ),
}));

function parsedExport(bookId: string | null = 'book-1'): NotesExport {
  return {
    format: 'do-epub-studio-notes',
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    bookTitle: 'Source Book',
    bookId,
    annotations: [
      {
        type: 'highlight',
        id: 'h1',
        selectedText: 'quoted text',
        color: '#ffeb3b',
        note: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        locator: { cfi: 'epubcfi(/6/4)', selectedText: 'quoted text', chapterRef: 'ch-1' },
      },
      {
        type: 'bookmark',
        id: 'b1',
        label: 'mark',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        locator: { cfi: 'epubcfi(/6/6)', selectedText: 'mark' },
      },
      {
        type: 'highlight',
        id: 'h2',
        selectedText: 'no anchor',
        color: '#ffeb3b',
        note: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        locator: null,
      },
    ],
  };
}

const VALID_EXPORT_MD = [
  '# Source Book - Exported Notes',
  '',
  '<!-- format: do-epub-studio-notes v1 -->',
  '<!-- exportedAt: 2026-01-01T00:00:00.000Z -->',
  '<!-- bookId: book-1 -->',
  '',
  '## Highlights',
  '',
  '- "quoted text" [epubcfi(/6/4)] (ch-1) (#ffeb3b)',
  '',
  '## Bookmarks',
  '',
  '- mark [epubcfi(/6/6)] (ch-1)',
  '',
  '## Comments',
  '',
  '- a thought [epubcfi(/6/4)] — "quoted text"',
  '',
].join('\n');

describe('useImportNotes — preview and confirm (issue #1620)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState = {
      bookId: 'book-1',
      sessionToken: 'token-1',
      capabilities: { canHighlight: true, canComment: true, canBookmark: true },
    };
    readerState.highlights = [];
    readerState.comments = [];
    readerState.bookmarks = [];
    mockPersist.mockResolvedValue(undefined);
  });

  it('previews a file without writing anything', async () => {
    const { result } = renderHook(() => useImportNotes());
    const file = new File([VALID_EXPORT_MD], 'notes.md', { type: 'text/markdown' });
    let outcome: Awaited<ReturnType<typeof result.current.previewNotesFile>> | undefined;
    await act(async () => {
      outcome = await result.current.previewNotesFile(file);
    });
    expect(outcome?.ok).toBe(true);
    expect(mockPersist).not.toHaveBeenCalled();
    if (outcome?.ok) {
      expect(outcome.preview.counts.total).toBe(3);
      expect(outcome.preview.counts.new).toBe(3);
      expect(outcome.preview.counts.unanchored).toBe(0);
    }
  });

  it('rejects an oversized file before decoding', async () => {
    const { result } = renderHook(() => useImportNotes());
    const file = new File(['x'.repeat(NOTES_IMPORT_MAX_FILE_BYTES + 1)], 'notes.md', {
      type: 'text/markdown',
    });
    let outcome: Awaited<ReturnType<typeof result.current.previewNotesFile>> | undefined;
    await act(async () => {
      outcome = await result.current.previewNotesFile(file);
    });
    expect(outcome).toMatchObject({ ok: false, reason: 'too_large' });
  });

  it('reports a stale preview when the book moved during the read', async () => {
    const { result } = renderHook(() => useImportNotes());
    const file = new File(['# Notes'], 'notes.md', { type: 'text/markdown' });
    let outcome: Awaited<ReturnType<typeof result.current.previewNotesFile>> | undefined;
    const pending = act(async () => {
      outcome = await result.current.previewNotesFile(file);
    });
    authState = { ...authState, bookId: 'book-2' };
    await pending;
    expect(outcome).toMatchObject({ ok: false, reason: 'stale' });
  });

  it('applies only anchored new records through the durable write path', async () => {
    const { result } = renderHook(() => useImportNotes());
    let outcome: Awaited<ReturnType<typeof result.current.confirmImport>> | undefined;
    await act(async () => {
      outcome = await result.current.confirmImport(parsedExport());
    });
    expect(mockPersist).toHaveBeenCalledTimes(2);
    expect(outcome).toMatchObject({ stale: false, applied: 2, skippedUnchanged: 0 });
    expect(readerState.addHighlight).toHaveBeenCalledTimes(1);
    expect(readerState.addBookmark).toHaveBeenCalledTimes(1);
    const entry = mockPersist.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(entry).toMatchObject({ bookId: 'book-1', type: 'highlight', synced: false });
  });

  it('imports comments as internal, never shared', async () => {
    const doc = parsedExport();
    doc.annotations = [
      {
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
      },
    ];
    const { result } = renderHook(() => useImportNotes());
    await act(async () => {
      await result.current.confirmImport(doc);
    });
    const entry = mockPersist.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(entry.visibility).toBe('internal');
    expect(entry.status).toBe('open');
  });

  it('reports partial failures and does not apply the failed record', async () => {
    mockPersist.mockRejectedValueOnce(new Error('quota exceeded'));
    const { result } = renderHook(() => useImportNotes());
    let outcome: Awaited<ReturnType<typeof result.current.confirmImport>> | undefined;
    await act(async () => {
      outcome = await result.current.confirmImport(parsedExport());
    });
    expect(outcome?.applied).toBe(1);
    expect(outcome?.failures).toHaveLength(1);
    expect(outcome?.failures[0]?.id).toBe('h1');
    expect(readerState.addHighlight).not.toHaveBeenCalled();
    expect(readerState.addBookmark).toHaveBeenCalledTimes(1);
  });

  it('refuses to apply when the book changed before confirm', async () => {
    const { result } = renderHook(() => useImportNotes());
    authState = { ...authState, bookId: 'book-2' };
    let outcome: Awaited<ReturnType<typeof result.current.confirmImport>> | undefined;
    await act(async () => {
      outcome = await result.current.confirmImport(parsedExport());
    });
    expect(outcome?.stale).toBe(true);
    expect(mockPersist).not.toHaveBeenCalled();
  });

  it('treats a missing session as stale', async () => {
    const { result } = renderHook(() => useImportNotes());
    authState = { ...authState, bookId: null, sessionToken: null };
    let outcome: Awaited<ReturnType<typeof result.current.confirmImport>> | undefined;
    await act(async () => {
      outcome = await result.current.confirmImport(parsedExport());
    });
    expect(outcome?.stale).toBe(true);
  });

  // Issue #1767: an interrupted import must report the notes that actually
  // reached storage, and must never keep writing into a reader the user left.
  // `parsedExport()` yields two anchored notes (one highlight, one bookmark).
  describe('interrupted import accounting (issue #1767)', () => {
    it('reports zero writes and no interruption when the book changed before confirm', async () => {
      const { result } = renderHook(() => useImportNotes());
      authState = { ...authState, bookId: 'book-2' };
      let outcome: Awaited<ReturnType<typeof result.current.confirmImport>> | undefined;
      await act(async () => {
        outcome = await result.current.confirmImport(parsedExport());
      });
      expect(outcome).toMatchObject({ stale: true, interrupted: false, applied: 0 });
      expect(mockPersist).not.toHaveBeenCalled();
      expect(readerState.addHighlight).not.toHaveBeenCalled();
      expect(readerState.addBookmark).not.toHaveBeenCalled();
    });

    it('counts a commit that lands while the reader navigates away, then stops', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockPersist.mockImplementationOnce(() => gate);

      const { result } = renderHook(() => useImportNotes());
      let pending!: Promise<ImportConfirmResult>;
      await act(async () => {
        pending = result.current.confirmImport(parsedExport());
        // The first durable write is in flight and unresolved.
        await vi.waitFor(() => expect(mockPersist).toHaveBeenCalledTimes(1));
      });

      // Navigation happens mid-commit: the write still lands.
      authState = { ...authState, bookId: 'book-2' };
      release();

      let outcome!: ImportConfirmResult;
      await act(async () => {
        outcome = await pending;
      });

      // One note was durably written, so this is an interruption, not a
      // zero-write stale result, and the queue holds exactly one entry.
      expect(outcome).toMatchObject({ stale: false, interrupted: true, applied: 1 });
      expect(mockPersist).toHaveBeenCalledTimes(1);
      // The new reader must be untouched by the import.
      expect(readerState.addHighlight).not.toHaveBeenCalled();
      expect(readerState.addBookmark).not.toHaveBeenCalled();
    });

    it('stops before the next write when navigation follows the first commit', async () => {
      // The UI update for the first committed note is the boundary at which
      // the user leaves; the loop must not start the second write afterwards.
      readerState.addHighlight.mockImplementationOnce(() => {
        authState = { ...authState, bookId: 'book-2' };
      });

      const { result } = renderHook(() => useImportNotes());
      let outcome!: ImportConfirmResult;
      await act(async () => {
        outcome = await result.current.confirmImport(parsedExport());
      });

      expect(outcome).toMatchObject({ stale: false, interrupted: true, applied: 1 });
      // Exactly one durable write: no later writes reach the queue.
      expect(mockPersist).toHaveBeenCalledTimes(1);
      expect(readerState.addHighlight).toHaveBeenCalledTimes(1);
      // The second note belongs to a reader the user already left.
      expect(readerState.addBookmark).not.toHaveBeenCalled();
    });

    it('completes both notes without interrupting when the reader stays put', async () => {
      const { result } = renderHook(() => useImportNotes());
      let outcome!: ImportConfirmResult;
      await act(async () => {
        outcome = await result.current.confirmImport(parsedExport());
      });
      expect(outcome).toMatchObject({ stale: false, interrupted: false, applied: 2 });
      expect(mockPersist).toHaveBeenCalledTimes(2);
      expect(readerState.addHighlight).toHaveBeenCalledTimes(1);
      expect(readerState.addBookmark).toHaveBeenCalledTimes(1);
    });
  });
});
