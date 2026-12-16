import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createRelocatedHandler } from '../features/reader/hooks/useEpubProgress';
import { useExportNotes } from '../features/reader/hooks/useExportNotes';
import { useReaderStore } from '../stores';

vi.mock('../lib/api', () => ({
  apiRequest: vi.fn().mockResolvedValue({}),
}));

vi.mock('../lib/offline', () => ({
  saveProgress: vi.fn().mockResolvedValue(undefined),
  saveAnnotation: vi.fn().mockResolvedValue(undefined),
  queueSync: vi.fn().mockResolvedValue(undefined),
  generateMutationId: vi.fn().mockReturnValue('test-mutation-id'),
}));

vi.mock('../lib/client-logger', () => ({
  logClientEvent: vi.fn(),
  createPerformanceMark: vi.fn(),
  measurePerformance: vi.fn(() => undefined),
}));

import { apiRequest } from '../lib/api';
import { saveProgress, queueSync } from '../lib/offline';
import { useAuthStore } from '../stores';

describe('createRelocatedHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useReaderStore.setState({
      progress: { locator: null, progressPercent: 0, updatedAt: null },
      progressRestored: true,
      currentChapter: null,
    });
    // The handler under test owns the session `token-123`, so the store must
    // hold that same session: a progress write may only happen while the
    // session that opened the book is still current.
    useAuthStore.setState({ sessionToken: 'token-123', bookId: 'book-1' });
  });

  it('creates handler function', () => {
    const setProgress = vi.fn();
    const setCurrentChapter = vi.fn();
    const onChapterChange = vi.fn();
    const markPageRead = vi.fn();
    const currentChapterRef = { current: null };

    const handler = createRelocatedHandler(
      'book-1',
      'token-123',
      setProgress,
      setCurrentChapter,
      [{ href: 'ch1.xhtml' }],
      currentChapterRef,
      onChapterChange,
      markPageRead,
    );

    expect(typeof handler.onRelocated).toBe('function');
    expect(typeof handler.flush).toBe('function');
  });

  it('saves progress when online', async () => {
    const setProgress = vi.fn();
    const setCurrentChapter = vi.fn();
    const onChapterChange = vi.fn();
    const markPageRead = vi.fn();
    const currentChapterRef = { current: null };

    const handler = createRelocatedHandler(
      'book-1',
      'token-123',
      setProgress,
      setCurrentChapter,
      [{ href: 'ch1.xhtml' }],
      currentChapterRef,
      onChapterChange,
      markPageRead,
    );

    Object.defineProperty(navigator, 'onLine', { value: true, writable: true });

    await handler.onRelocated({
      start: { cfi: 'epubcfi(/6/4)', percentage: 0.5, href: 'ch1.xhtml' },
    });
    // GOAP-224 B6: online PUTs are debounced; flush to force the save.
    await handler.flush();

    expect(setProgress).toHaveBeenCalled();
    expect(onChapterChange).toHaveBeenCalled();
    expect(apiRequest).toHaveBeenCalled();
  });

  it('queues offline when offline', async () => {
    const setProgress = vi.fn();
    const setCurrentChapter = vi.fn();
    const onChapterChange = vi.fn();
    const markPageRead = vi.fn();
    const currentChapterRef = { current: null };

    const handler = createRelocatedHandler(
      'book-1',
      'token-123',
      setProgress,
      setCurrentChapter,
      [{ href: 'ch1.xhtml' }],
      currentChapterRef,
      onChapterChange,
      markPageRead,
    );

    Object.defineProperty(navigator, 'onLine', { value: false, writable: true });

    await handler.onRelocated({
      start: { cfi: 'epubcfi(/6/4)', percentage: 0.5, href: 'ch1.xhtml' },
    });

    expect(saveProgress).toHaveBeenCalled();
    expect(queueSync).toHaveBeenCalled();
  });

  it('queues offline when API fails', async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(new Error('Network error'));
    const setProgress = vi.fn();
    const setCurrentChapter = vi.fn();
    const onChapterChange = vi.fn();
    const markPageRead = vi.fn();
    const currentChapterRef = { current: null };

    const handler = createRelocatedHandler(
      'book-1',
      'token-123',
      setProgress,
      setCurrentChapter,
      [{ href: 'ch1.xhtml' }],
      currentChapterRef,
      onChapterChange,
      markPageRead,
    );

    Object.defineProperty(navigator, 'onLine', { value: true, writable: true });

    await handler.onRelocated({
      start: { cfi: 'epubcfi(/6/4)', percentage: 0.5, href: 'ch1.xhtml' },
    });
    // GOAP-224 B6: online PUTs are debounced; flush to force the save.
    await handler.flush();

    expect(saveProgress).toHaveBeenCalled();
  });

  it('updates chapter when toc item found', async () => {
    const setProgress = vi.fn();
    const setCurrentChapter = vi.fn();
    const onChapterChange = vi.fn();
    const markPageRead = vi.fn();
    const currentChapterRef = { current: null };

    const handler = createRelocatedHandler(
      'book-1',
      'token-123',
      setProgress,
      setCurrentChapter,
      [{ href: 'ch1.xhtml' }, { href: 'ch2.xhtml' }],
      currentChapterRef,
      onChapterChange,
      markPageRead,
    );

    Object.defineProperty(navigator, 'onLine', { value: true, writable: true });

    await handler.onRelocated({
      start: { cfi: 'epubcfi(/6/4)', percentage: 0.5, href: 'ch2.xhtml' },
    });

    expect(setCurrentChapter).toHaveBeenCalledWith('ch2.xhtml');
    expect(currentChapterRef.current).toBe('ch2.xhtml');
  });
});

describe('useExportNotes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useReaderStore.setState({
      highlights: [
        {
          id: 'h1',
          selectedText: 'highlighted text',
          color: '#ff0000',
          note: 'My note',
          chapterRef: null,
          cfiRange: null,
          createdAt: '',
          updatedAt: '',
        },
      ],
      comments: [
        {
          id: 'c1',
          body: 'Great point!',
          status: 'open',
          selectedText: 'some text',
          displayName: 'a',
          isOwn: false,
          chapterRef: null,
          cfiRange: null,
          visibility: 'shared',
          parentCommentId: null,
          createdAt: '',
          updatedAt: '',
          resolvedAt: null,
        },
        {
          id: 'c2',
          body: 'Deleted',
          status: 'deleted',
          selectedText: null,
          displayName: 'a',
          isOwn: false,
          chapterRef: null,
          cfiRange: null,
          visibility: 'shared',
          parentCommentId: null,
          createdAt: '',
          updatedAt: '',
          resolvedAt: null,
        },
      ],
    });
  });

  it('returns handleExportNotes function', () => {
    const { result } = renderHook(() => useExportNotes());
    expect(typeof result.current.handleExportNotes).toBe('function');
  });

  it('exports notes as markdown', async () => {
    const { result } = renderHook(() => useExportNotes());
    const mockClick = vi.fn();
    const createElement = vi.spyOn(document, 'createElement');
    createElement.mockReturnValue({
      click: mockClick,
      href: '',
      download: '',
    } as unknown as ReturnType<typeof document.createElement>);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:url');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    // The markdown export derives the portable book identity (async) before
    // writing the blob, so the download lands a microtask later.
    await result.current.handleExportNotes('My Book');

    expect(mockClick).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
