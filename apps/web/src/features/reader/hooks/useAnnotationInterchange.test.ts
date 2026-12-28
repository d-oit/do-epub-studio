import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  useAnnotationInterchange,
  useAnnotationInterchangeHydration,
} from './useAnnotationInterchange';
import { buildAnnotationInterchange } from '../lib/annotation-interchange';
import { useAuthStore, useReaderStore } from '../../../stores';
import type { Highlight } from '../../../stores/reader';
import type { AnnotationInterchangeDocument } from '@do-epub-studio/schema';

const apiMock = vi.hoisted(() => ({
  fetchAnnotationInterchange: vi.fn(),
  saveAnnotationInterchange: vi.fn(),
}));

// Only the network boundary is mocked: the real hook, real interchange lib,
// and real stores run, so the shared-cell behavior is genuinely exercised.
vi.mock('../../../lib/api/annotation-interchange', () => ({
  fetchAnnotationInterchange: apiMock.fetchAnnotationInterchange,
  saveAnnotationInterchange: apiMock.saveAnnotationInterchange,
}));

/** JSON payloads handed to `new Blob([text])` by exportDraft, in order. */
const blobs: string[] = [];

class MockBlob {
  constructor(parts: unknown[]) {
    blobs.push(parts.map((part) => String(part)).join(''));
  }
}

function makeDocument(bookId: string, highlightIds: string[]): AnnotationInterchangeDocument {
  return buildAnnotationInterchange({
    bookId,
    bookTitle: 'My Book',
    collectionId: `collection-${bookId}-${highlightIds.join('-')}`,
    state: {
      highlights: highlightIds.map((id) => ({
        id,
        chapterRef: 'ch-1',
        cfiRange: 'epubcfi(/6/4)',
        selectedText: `quoted text ${id}`,
        note: `note ${id}`,
        color: '#ffeb3b',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })),
      comments: [],
      bookmarks: [],
    },
  });
}

function resetStores() {
  act(() => {
    useAuthStore.setState({ bookId: 'book-1', bookTitle: 'My Book', sessionToken: 'reader-token' });
    useReaderStore.setState({
      highlights: [],
      comments: [],
      bookmarks: [],
      annotationInterchangeDocument: null,
      annotationInterchangeBookId: null,
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  blobs.length = 0;
  apiMock.fetchAnnotationInterchange.mockResolvedValue(null);
  apiMock.saveAnnotationInterchange.mockResolvedValue(undefined);
  resetStores();
  vi.stubGlobal('Blob', MockBlob);
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  act(() => {
    useAuthStore.setState({ bookId: null, bookTitle: null, sessionToken: null });
    useReaderStore.setState({
      highlights: [],
      comments: [],
      bookmarks: [],
      annotationInterchangeDocument: null,
      annotationInterchangeBookId: null,
    });
  });
});

describe('useAnnotationInterchangeHydration (GOAP-318)', () => {
  it('hydrates the shared store cell exactly once per book/session', async () => {
    const document = makeDocument('book-1', ['h0']);
    apiMock.fetchAnnotationInterchange.mockResolvedValue(document);

    renderHook(() => useAnnotationInterchangeHydration('book-1'));

    await waitFor(() => {
      expect(useReaderStore.getState().annotationInterchangeDocument).toEqual(document);
    });
    expect(apiMock.fetchAnnotationInterchange).toHaveBeenCalledTimes(1);
    expect(useReaderStore.getState().annotationInterchangeBookId).toBe('book-1');
    // The fetched document is also merged into the live reader state.
    expect(useReaderStore.getState().highlights.some((h) => h.id === 'h0')).toBe(true);
  });

  it('consumers never re-hydrate: mounting export/import adds no GET', async () => {
    const document = makeDocument('book-1', ['h0']);
    apiMock.fetchAnnotationInterchange.mockResolvedValue(document);
    renderHook(() => useAnnotationInterchangeHydration('book-1'));
    await waitFor(() => {
      expect(useReaderStore.getState().annotationInterchangeDocument).toEqual(document);
    });

    renderHook(() => useAnnotationInterchange('book-1', 'My Book'));
    renderHook(() => useAnnotationInterchange('book-1', 'My Book'));

    expect(apiMock.fetchAnnotationInterchange).toHaveBeenCalledTimes(1);
  });
});

describe('useAnnotationInterchange export/import (GOAP-318)', () => {
  it('same-session export after import downloads the merged document, not the pre-import draft', async () => {
    const original = makeDocument('book-1', ['h0']);
    apiMock.fetchAnnotationInterchange.mockResolvedValue(original);
    renderHook(() => useAnnotationInterchangeHydration('book-1'));
    await waitFor(() => {
      expect(useReaderStore.getState().annotationInterchangeDocument).toEqual(original);
    });

    const { result } = renderHook(() => useAnnotationInterchange('book-1', 'My Book'));
    const incoming = makeDocument('book-1', ['h1']);
    const file = new File([JSON.stringify(incoming)], 'backup.json', { type: 'application/json' });
    await act(async () => {
      await result.current.importDraft(file);
    });

    expect(apiMock.saveAnnotationInterchange).toHaveBeenCalledTimes(1);
    // The import merged into the shared cell instead of refetching.
    expect(apiMock.fetchAnnotationInterchange).toHaveBeenCalledTimes(1);
    const saved = apiMock.saveAnnotationInterchange.mock.calls[0]?.[1] as
      AnnotationInterchangeDocument | undefined;
    expect(saved).toBeDefined();
    expect(useReaderStore.getState().annotationInterchangeDocument).toEqual(saved);

    act(() => {
      result.current.exportDraft();
    });

    expect(blobs).toHaveLength(1);
    const exported = JSON.parse(blobs[0] ?? '') as AnnotationInterchangeDocument;
    expect(exported).toEqual(saved);
    expect(exported.items.map((item) => item.id).sort()).toEqual([
      'urn:do-epub-studio:annotation:h0',
      'urn:do-epub-studio:annotation:h1',
    ]);
  });

  it('ignores a stored document that belongs to a different book', () => {
    const otherBookDoc = makeDocument('book-1', ['h0']);
    act(() => {
      useReaderStore.getState().setAnnotationInterchangeDocument('book-1', otherBookDoc);
      useAuthStore.setState({ bookId: 'book-2', bookTitle: 'Other Book' });
    });

    const { result } = renderHook(() => useAnnotationInterchange('book-2', 'Other Book'));
    act(() => {
      result.current.exportDraft();
    });

    expect(blobs).toHaveLength(1);
    const exported = JSON.parse(blobs[0] ?? '') as AnnotationInterchangeDocument;
    expect(exported.source).toBe('urn:do-epub-studio:publication:book-2');
    expect(exported.items).toEqual([]);
    expect(exported).not.toEqual(otherBookDoc);
  });

  it('falls back to the live reader state when no stored document exists', () => {
    const liveHighlight: Highlight = {
      id: 'live-1',
      chapterRef: 'ch-1',
      cfiRange: 'epubcfi(/6/4)',
      selectedText: 'live text',
      note: 'live note',
      color: '#ffeb3b',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    act(() => {
      useReaderStore.setState({ highlights: [liveHighlight] });
    });

    const { result } = renderHook(() => useAnnotationInterchange('book-1', 'My Book'));
    act(() => {
      result.current.exportDraft();
    });

    expect(blobs).toHaveLength(1);
    const exported = JSON.parse(blobs[0] ?? '') as AnnotationInterchangeDocument;
    expect(exported.items.map((item) => item.id)).toEqual(['urn:do-epub-studio:annotation:live-1']);
  });
});
