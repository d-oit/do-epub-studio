import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup, waitFor } from '@testing-library/react';
import { useReaderEpub } from './useReaderEpub';
import type { Theme, FontSize } from '../../../stores';

// Stable `t` identity: a fresh function per render re-runs the init effect
// (its dep array includes `t`), looping display calls in these tests.
const mockT = (key: string): string => key;
vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: mockT, locale: 'en' }),
}));

vi.mock('../../../lib/api', () => ({
  apiRequest: vi.fn().mockResolvedValue({ locator: null, progressPercent: 0 }),
  API_BASE_URL: 'http://localhost:8787',
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  getApiUrl: vi.fn(),
}));

vi.mock('../../../lib/client-logger', () => ({
  logClientEvent: vi.fn(),
  createPerformanceMark: vi.fn(),
  measurePerformance: vi.fn(),
  observePerformance: vi.fn(),
  reportPerformanceMetrics: vi.fn(),
}));

vi.mock('@do-epub-studio/reader-core', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as Record<string, unknown>),
    createEpubLoader: createEpubLoaderMock,
  };
});

vi.mock('../../../lib/offline', () => ({
  saveProgress: vi.fn(),
  queueSync: vi.fn(),
  getProgress: vi.fn(),
  generateMutationId: vi.fn(() => 'mock-mutation-id'),
}));

const { mockRendition, mockBook, mockEpubFn, createEpubLoaderMock } = vi.hoisted(() => {
  const rendition = {
    themes: { registerRules: vi.fn(), select: vi.fn() },
    hooks: {
      content: { register: vi.fn() },
      render: { register: vi.fn() },
    },
    display: vi.fn(),
    getContents: vi.fn(() => []),
    on: vi.fn(),
    off: vi.fn(),
    annotations: {
      append: vi.fn(),
      remove: vi.fn(),
      [Symbol.iterator]: function* () {
        yield* [].entries();
      },
    },
    next: vi.fn(),
    prev: vi.fn(),
    destroy: vi.fn(),
    location: null,
  };
  const book = {
    ready: Promise.resolve(),
    loaded: {
      navigation: Promise.resolve({ toc: [] }),
      metadata: Promise.resolve(new Map()),
    },
    packaging: { direction: 'default', metadata: new Map() },
    locations: { size: 0, generate: vi.fn().mockResolvedValue(undefined) },
    renderTo: vi.fn(() => rendition),
    destroy: vi.fn(),
  };
  return {
    mockRendition: rendition,
    mockBook: book,
    mockEpubFn: vi.fn(() => book),
    createEpubLoaderMock: vi.fn(() => ({
      load: vi.fn().mockResolvedValue(undefined),
      getBook: vi.fn(() => book),
      destroy: vi.fn(),
    })),
  };
});

vi.mock('@intity/epub-js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // The hook validates stored CFIs with the real EpubCFI parser; only the
  // book factory is stubbed.
  return { ...actual, default: mockEpubFn };
});

const mockReaderStore: Record<string, unknown> = {
  setProgress: vi.fn(),
  setError: vi.fn(),
  setCurrentChapter: vi.fn(),
  setBookDirection: vi.fn(),
  setBookWritingMode: vi.fn(),
  setIsFixedLayout: vi.fn(),
};

const mockPreferencesState = {
  reader: {
    theme: 'light' as Theme,
    fontSize: 'medium' as FontSize,
    fontFamily: 'serif' as const,
    lineHeight: 2,
    pageWidth: 'normal' as const,
    direction: 'default' as const,
    writingMode: 'horizontal-tb' as const,
  },
};

const mockAuthState = {
  sessionToken: 'mock-token',
  bookId: 'mock-book-id',
};

vi.mock('../../../stores', async () => {
  const actual = await vi.importActual('../../../stores');
  return {
    ...actual,
    useAuthStore: (selector: ((s: typeof mockAuthState) => unknown) | undefined) =>
      selector ? selector(mockAuthState) : mockAuthState,
    useReaderStore: (selector: ((s: typeof mockReaderStore) => unknown) | undefined) =>
      selector ? selector(mockReaderStore) : mockReaderStore,
    usePreferencesStore: (selector: ((s: typeof mockPreferencesState) => unknown) | undefined) =>
      selector ? selector(mockPreferencesState) : mockPreferencesState,
  };
});

function createRefs() {
  const viewer = document.createElement('div');
  const root = document.createElement('div');
  root.style.setProperty('--color-background', '#fff');
  root.style.setProperty('--color-foreground', '#000');
  const highlightsRef = { current: [] };
  const commentsRef = { current: [] };
  return {
    viewerRef: { current: viewer },
    rootRef: { current: root },
    highlightsRef,
    commentsRef,
  };
}

describe('useReaderEpub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('initializes Rendition from epubUrl', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();

    renderHook(() =>
      useReaderEpub(
        'http://test.epub',
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
      ),
    );

    await waitFor(() => {
      expect(createEpubLoaderMock).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(mockBook.renderTo).toHaveBeenCalledWith(refs.viewerRef.current, {
        width: '100%',
        height: '100%',
        spread: 'auto',
        sandbox: ['allow-same-origin'],
      });
    });

    await waitFor(() => {
      expect(mockRendition.display).toHaveBeenCalled();
    });
  });

  it('uses the latest progress CFI without recreating the rendition', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();
    // apps/web targets ES2022, so keep this controlled loader gate in executor form.
    let releaseLoad!: () => void;
    const loadPromise = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const loader = {
      load: vi.fn(() => loadPromise),
      getBook: vi.fn(() => mockBook),
      destroy: vi.fn(),
    };
    createEpubLoaderMock.mockReturnValueOnce(loader);
    mockRendition.display.mockResolvedValue(undefined);
    const initialProps: { progressCfi: string | undefined } = { progressCfi: undefined };

    const { rerender } = renderHook(
      ({ progressCfi }: { progressCfi?: string }) =>
        useReaderEpub(
          'http://test.epub',
          refs.viewerRef,
          refs.rootRef,
          refs.highlightsRef,
          refs.commentsRef,
          onNavigate,
          progressCfi,
        ),
      { initialProps },
    );

    await waitFor(() => expect(loader.load).toHaveBeenCalled());
    rerender({ progressCfi: 'epubcfi(/6/999!/4)' });
    await act(async () => {
      releaseLoad();
      await loadPromise;
    });

    await waitFor(() => expect(mockRendition.display).toHaveBeenCalledWith('epubcfi(/6/999!/4)'));
    expect(createEpubLoaderMock).toHaveBeenCalledTimes(1);
    expect(mockBook.renderTo).toHaveBeenCalledTimes(1);
    expect(loader.destroy).not.toHaveBeenCalled();
  });

  it('falls back to the first section when the stored CFI cannot be displayed', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();
    mockRendition.display
      .mockRejectedValueOnce(new Error('stale cfi'))
      .mockResolvedValue(undefined);

    renderHook(() =>
      useReaderEpub(
        'http://test.epub',
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
        'epubcfi(/6/999!/4)',
      ),
    );

    await waitFor(() => {
      expect(mockRendition.display).toHaveBeenCalledTimes(2);
    });
    expect(mockRendition.display).toHaveBeenNthCalledWith(1, 'epubcfi(/6/999!/4)');
    expect(mockRendition.display).toHaveBeenNthCalledWith(2);
    const { logClientEvent } = await import('../../../lib/client-logger');
    expect(vi.mocked(logClientEvent)).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'reader.display_fallback' }),
    );
  });

  it('drops an unparseable stored CFI instead of displaying it', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();
    mockRendition.display.mockResolvedValue(undefined);

    renderHook(() =>
      useReaderEpub(
        'http://test.epub',
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
        'epubcfi(/6/4)',
      ),
    );

    await waitFor(() => {
      expect(mockRendition.display).toHaveBeenCalledTimes(1);
    });
    // The invalid value never reaches epub.js (which would throw inside its
    // display queue as an unhandled error).
    expect(mockRendition.display).toHaveBeenCalledWith(undefined);
    const { logClientEvent } = await import('../../../lib/client-logger');
    expect(vi.mocked(logClientEvent)).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'reader.progress_cfi_invalid' }),
    );
  });

  it('does not initialize when epubUrl is null', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();

    renderHook(() =>
      useReaderEpub(
        null,
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
      ),
    );

    await waitFor(() => {
      expect(createEpubLoaderMock).not.toHaveBeenCalled();
    });
  });

  it('detects fixed-layout from packaging metadata', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();

    mockBook.packaging = {
      direction: 'default',
      metadata: new Map([['layout', 'pre-paginated']]),
    };

    renderHook(() =>
      useReaderEpub(
        'http://test.epub',
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
      ),
    );

    await waitFor(() => {
      expect(mockReaderStore.setIsFixedLayout).toHaveBeenCalledWith(true);
    });
  });

  it('applies defaultDirection option based on packaging direction', async () => {
    const refs = createRefs();

    const onNavigate = vi.fn();
    renderHook(() =>
      useReaderEpub(
        'http://test.epub',
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
      ),
    );

    await waitFor(() => {
      expect(mockBook.renderTo).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ defaultDirection: undefined }),
      );
    });
  });

  it('registers relocated and displayed event handlers', async () => {
    const refs = createRefs();
    const onNavigate = vi.fn();

    renderHook(() =>
      useReaderEpub(
        'http://test.epub',
        refs.viewerRef,
        refs.rootRef,
        refs.highlightsRef,
        refs.commentsRef,
        onNavigate,
      ),
    );

    await waitFor(() => {
      expect(mockRendition.on).toHaveBeenCalledWith('relocated', expect.any(Function));
    });

    await waitFor(() => {
      expect(mockRendition.on).toHaveBeenCalledWith('displayed', expect.any(Function));
    });
  });

  describe('keyboard navigation', () => {
    function setupAndFlush() {
      const refs = createRefs();
      const onNavigate = vi.fn();
      const hook = renderHook(() =>
        useReaderEpub(
          'http://test.epub',
          refs.viewerRef,
          refs.rootRef,
          refs.highlightsRef,
          refs.commentsRef,
          onNavigate,
        ),
      );
      return hook;
    }

    it('calls rendition.next on ArrowRight keydown', async () => {
      setupAndFlush();

      await waitFor(() => {
        expect(mockRendition.display).toHaveBeenCalled();
      });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      });

      expect(mockRendition.next).toHaveBeenCalledTimes(1);
      expect(mockRendition.prev).not.toHaveBeenCalled();
    });

    it('calls rendition.prev on ArrowLeft keydown', async () => {
      setupAndFlush();

      await waitFor(() => {
        expect(mockRendition.display).toHaveBeenCalled();
      });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      });

      expect(mockRendition.prev).toHaveBeenCalledTimes(1);
      expect(mockRendition.next).not.toHaveBeenCalled();
    });

    it('does not respond to other keys', async () => {
      setupAndFlush();

      await waitFor(() => {
        expect(mockRendition.next).not.toHaveBeenCalled();
      });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      });

      expect(mockRendition.next).not.toHaveBeenCalled();
      expect(mockRendition.prev).not.toHaveBeenCalled();
    });

    it('ignores arrow keys whose target is a text field (F5 regression)', async () => {
      setupAndFlush();

      await waitFor(() => {
        expect(mockRendition.display).toHaveBeenCalled();
      });

      const input = document.createElement('input');
      const textarea = document.createElement('textarea');
      const select = document.createElement('select');
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      document.body.append(input, textarea, select, editable);

      act(() => {
        for (const el of [input, textarea, select, editable]) {
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        }
      });

      expect(mockRendition.next).not.toHaveBeenCalled();
      expect(mockRendition.prev).not.toHaveBeenCalled();
      input.remove();
      textarea.remove();
      select.remove();
      editable.remove();
    });

    it('ignores arrow keys while a reader panel is open (F5 regression)', async () => {
      const hook = setupAndFlush();

      await waitFor(() => {
        expect(mockRendition.display).toHaveBeenCalled();
      });

      // The store is mocked as a plain selector object in this file, so mutate
      // it and rerender to re-register the keydown effect with the panel open.
      mockReaderStore.activePanel = 'settings';
      hook.rerender();

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      });

      expect(mockRendition.next).not.toHaveBeenCalled();
      expect(mockRendition.prev).not.toHaveBeenCalled();

      mockReaderStore.activePanel = null;
      hook.rerender();

      // Sanity: with the panel closed again, page-turn works.
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      });
      expect(mockRendition.next).toHaveBeenCalledTimes(1);
    });

    it('ignores arrow keys while a modal dialog is open (F5 regression)', async () => {
      setupAndFlush();

      await waitFor(() => {
        expect(mockRendition.display).toHaveBeenCalled();
      });

      const modal = document.createElement('div');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      });

      expect(mockRendition.next).not.toHaveBeenCalled();
      modal.remove();
    });

    it('cleans up event listener on unmount', async () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');

      const { unmount } = setupAndFlush();

      await waitFor(() => {
        expect(addSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
      });

      act(() => {
        unmount();
      });

      expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
      addSpy.mockRestore();
      removeSpy.mockRestore();
    });
  });
});
