import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useImportNotes } from '../features/reader/hooks/useImportNotes';
import {
  importNotesFromMarkdown,
  type NotesImportResult,
} from '../features/reader/hooks/useExportNotes';
import { mergeById } from '../features/reader/hooks/useImportNotes';
import { MAX_NOTES_IMPORT_BYTES } from '../features/reader/lib/notes-types';

vi.mock('../features/reader/hooks/useExportNotes', () => ({
  importNotesFromMarkdown: vi.fn(),
}));

const mockSetHighlights = vi.fn();
const mockSetComments = vi.fn();
const mockSetBookmarks = vi.fn();

vi.mock('../stores', () => ({
  useReaderStore: vi.fn((selector) => {
    const state = {
      highlights: [
        {
          id: 'h1',
          selectedText: 'existing',
          chapterRef: 'ch1',
          cfiRange: 'cfi1',
          color: '#ff0',
          note: null,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
      ],
      comments: [
        {
          id: 'c1',
          text: 'existing comment',
          chapterRef: 'ch1',
          status: 'open',
          createdAt: '2026-01-01',
          displayName: 'user',
          isOwn: true,
        },
      ],
      bookmarks: [{ id: 'b1', label: 'existing bookmark', chapterRef: 'ch1', cfi: 'cfi1' }],
      setHighlights: mockSetHighlights,
      setComments: mockSetComments,
      setBookmarks: mockSetBookmarks,
    };
    if (typeof selector === 'function') {
      return selector(state);
    }
    return state;
  }),
}));

function createFile(content: string): File {
  return new File([content], 'notes.md', { type: 'text/markdown' });
}

describe('mergeById', () => {
  it('adds new items once and keeps existing edits on re-import', () => {
    const first = { id: 'c-1', body: 'first' };
    const second = { id: 'c-2', body: 'second' };
    const afterFirst = mergeById([], [first]);
    const afterSecond = mergeById(afterFirst, [second]);
    expect(afterSecond.map((item) => item.id)).toEqual(['c-1', 'c-2']);

    const edited = { ...first, body: 'locally edited' };
    const afterReimport = mergeById([edited], [first]);
    expect(afterReimport).toEqual([edited]);
  });
});

describe('useImportNotes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('merges imported highlights with existing', async () => {
    vi.mocked(importNotesFromMarkdown).mockReturnValue({
      ok: true,
      highlights: [
        {
          id: 'h2',
          selectedText: 'imported',
          chapterRef: 'ch2',
          cfiRange: 'cfi2',
          color: '#0f0',
          note: null,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
      ],
      comments: [],
      bookmarks: [],
      skipped: 0,
      errors: [],
    });

    const { result } = renderHook(() => useImportNotes());
    const file = createFile('# Highlights\n- imported');

    await act(async () => {
      await result.current.handleImportNotes(file);
    });

    expect(mockSetHighlights).toHaveBeenCalledWith([
      {
        id: 'h1',
        selectedText: 'existing',
        chapterRef: 'ch1',
        cfiRange: 'cfi1',
        color: '#ff0',
        note: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
      {
        id: 'h2',
        selectedText: 'imported',
        chapterRef: 'ch2',
        cfiRange: 'cfi2',
        color: '#0f0',
        note: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
  });

  it('keeps the existing item when an imported ID collides', async () => {
    vi.mocked(importNotesFromMarkdown).mockReturnValue({
      ok: true,
      highlights: [
        {
          id: 'h1',
          selectedText: 'updated',
          chapterRef: 'ch1',
          cfiRange: 'cfi1',
          color: '#f00',
          note: null,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
      ],
      comments: [],
      bookmarks: [],
      skipped: 0,
      errors: [],
    });

    const { result } = renderHook(() => useImportNotes());
    const file = createFile('# Highlights\n- updated');

    await act(async () => {
      await result.current.handleImportNotes(file);
    });

    expect(mockSetHighlights).toHaveBeenCalledWith([
      {
        id: 'h1',
        selectedText: 'existing',
        chapterRef: 'ch1',
        cfiRange: 'cfi1',
        color: '#ff0',
        note: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
  });

  it('rejects files above the import byte limit without mutating state', async () => {
    const { result } = renderHook(() => useImportNotes());
    const oversized = new File([new Uint8Array(MAX_NOTES_IMPORT_BYTES + 1)], 'notes.md', {
      type: 'text/markdown',
    });

    let importResult: NotesImportResult | undefined;
    await act(async () => {
      importResult = await result.current.handleImportNotes(oversized);
    });

    expect(importResult?.ok).toBe(false);
    expect(importResult?.errors[0]).toContain('byte limit');
    expect(mockSetHighlights).not.toHaveBeenCalled();
    expect(mockSetComments).not.toHaveBeenCalled();
    expect(mockSetBookmarks).not.toHaveBeenCalled();
  });

  it('returns error result when import fails', async () => {
    vi.mocked(importNotesFromMarkdown).mockReturnValue({
      ok: false,
      highlights: [],
      comments: [],
      bookmarks: [],
      skipped: 0,
      errors: ['Invalid format'],
    });

    const { result } = renderHook(() => useImportNotes());
    const file = createFile('invalid');

    let importResult: NotesImportResult | undefined;
    await act(async () => {
      importResult = await result.current.handleImportNotes(file);
    });

    expect(importResult).toBeDefined();
    expect(importResult?.ok).toBe(false);
    expect(mockSetHighlights).not.toHaveBeenCalled();
  });

  it('returns ok:false when import has no data and fails', async () => {
    vi.mocked(importNotesFromMarkdown).mockReturnValue({
      ok: false,
      highlights: [],
      comments: [],
      bookmarks: [],
      skipped: 0,
      errors: [],
    });

    const { result } = renderHook(() => useImportNotes());
    const file = createFile('empty');

    let importResult: NotesImportResult | undefined;
    await act(async () => {
      importResult = await result.current.handleImportNotes(file);
    });

    expect(importResult).toBeDefined();
    expect(importResult?.ok).toBe(false);
    expect(mockSetHighlights).not.toHaveBeenCalled();
  });
});
