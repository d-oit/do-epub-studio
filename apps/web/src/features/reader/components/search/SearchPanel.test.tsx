import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SearchPanel } from './SearchPanel';
import * as useReaderSearchHook from '../../hooks/useReaderSearch';
import type { Book } from '@intity/epub-js';

vi.mock('../../hooks/useReaderSearch', () => ({
  useReaderSearch: vi.fn(),
  highlightRanges: vi.fn((excerpt: string, query: string) =>
    excerpt.includes(query)
      ? [
          { text: excerpt.slice(0, excerpt.indexOf(query)), hit: false },
          { text: query, hit: true },
          { text: excerpt.slice(excerpt.indexOf(query) + query.length), hit: false },
        ]
      : [{ text: excerpt, hit: false }],
  ),
}));

const mockUseReaderSearch = useReaderSearchHook.useReaderSearch as unknown as ReturnType<
  typeof vi.fn
>;

/** Full hook return shape so panel destructuring never sees undefined. */
function mockSearchState(overrides: Record<string, unknown> = {}) {
  return {
    results: [],
    isSearching: false,
    error: null,
    hasMore: false,
    incomplete: false,
    pageOffset: 0,
    loadMore: vi.fn(),
    ...overrides,
  };
}

describe('SearchPanel', () => {
  const mockOnClose = vi.fn();
  const mockOnNavigate = vi.fn();
  const mockT = vi.fn((key: string, params?: Record<string, unknown>) => {
    if (key === 'reader.searchResultLabel')
      return `Search result ${params?.index}: ${params?.chapter}`;
    return key;
  });
  const mockBook = {} as Book;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders input + zero results on empty query', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    expect(screen.getByRole('searchbox')).toBeInTheDocument();
    expect(screen.queryByText('reader.searchMatches')).not.toBeInTheDocument();
  });

  it('shows results after typing and waiting for debounce', () => {
    const mockResults = [
      {
        cfi: 'epubcfi(/1/2)',
        cfiRange: 'epubcfi(/1/2)',
        excerpt: 'the quick brown fox',
        chapterTitle: 'Chapter 1',
      },
    ];
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: mockResults }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'fox' } });

    expect(screen.getByText('reader.searchMatches')).toBeInTheDocument();
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    expect(screen.getByText(/the quick brown/)).toBeInTheDocument();
  });

  it('invokes navigation callback on result click', () => {
    const mockResults = [
      {
        cfi: 'epubcfi(/1/2)',
        cfiRange: 'epubcfi(/1/2)',
        excerpt: 'the quick brown fox',
        chapterTitle: 'Chapter 1',
      },
    ];
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: mockResults }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'fox' } });

    const resultButton = screen.getByRole('button', { name: /Search result 1: Chapter 1/ });
    fireEvent.click(resultButton);

    expect(mockOnNavigate).toHaveBeenCalledWith('epubcfi(/1/2)');
  });

  it('labels each result button with an accessible search-result label', () => {
    const mockResults = [
      {
        cfi: 'epubcfi(/1/2)',
        cfiRange: 'epubcfi(/1/2)',
        excerpt: 'the quick brown fox',
        chapterTitle: 'Chapter 1',
      },
      {
        cfi: 'epubcfi(/1/3)',
        cfiRange: 'epubcfi(/1/3)',
        excerpt: 'lazy dog',
        chapterTitle: 'Chapter 2',
      },
    ];
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: mockResults }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'fox' } });

    expect(screen.getByRole('button', { name: 'Search result 1: Chapter 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search result 2: Chapter 2' })).toBeInTheDocument();
  });

  it('shows no results message when query has no matches', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'xyz' } });

    expect(screen.getByText('reader.searchNoResults')).toBeInTheDocument();
  });

  it('shows error message when error is set', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [], error: 'Boom' }));
    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    // The error replaces the zero-hit message — never both at once (#1656).
    expect(screen.queryByText('reader.searchNoResults')).not.toBeInTheDocument();
  });

  it('calls onClose when close button is clicked', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));
    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'a11y.close' }));
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('calls onClose on Escape key press when open', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));
    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });

  it('renders clear button with title attribute when query is present and restores focus on clear', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');
    expect(screen.queryByRole('button', { name: 'reader.clearSearch' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'fox' } });
    const clearBtn = screen.getByRole('button', { name: 'reader.clearSearch' });
    expect(clearBtn).toBeInTheDocument();
    expect(clearBtn).toHaveAttribute('title', 'reader.clearSearch');

    fireEvent.click(clearBtn);
    expect(input).toHaveValue('');
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('button', { name: 'reader.clearSearch' })).not.toBeInTheDocument();
  });

  it('clears query when Escape is pressed on search input with text without closing panel', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));

    render(
      <SearchPanel
        isOpen
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'fox' } });

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('');
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it('does not render when isOpen is false', () => {
    mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [] }));
    render(
      <SearchPanel
        isOpen={false}
        book={mockBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  describe('result list flow (issue #1657)', () => {
    function typeQuery(container: HTMLElement) {
      const input = container.querySelector('input[type="search"]') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'test' } });
    }

    function makeResults(total: number) {
      return Array.from({ length: total }, (_, i) => ({
        cfi: `cfi${i}`,
        cfiRange: `cfi${i}`,
        excerpt: `result ${i} excerpt`,
        chapterTitle: `Chapter ${i}`,
      }));
    }

    it('renders every result of the bounded page in normal list flow', () => {
      const mockResults = makeResults(50);
      mockUseReaderSearch.mockReturnValue(mockSearchState({ results: mockResults }));

      const { container } = render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );

      typeQuery(container);

      // No absolute positioning: every hit of the page is in the DOM.
      const items = container.querySelectorAll('ul li');
      expect(items).toHaveLength(50);
      const styled = container.querySelectorAll('li[style*="absolute"]');
      expect(styled).toHaveLength(0);
    });

    it('resets scroll on a new search even when the result count is unchanged', () => {
      const mockResults = makeResults(10);
      mockUseReaderSearch.mockReturnValue(mockSearchState({ results: mockResults }));

      const { container, rerender } = render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );

      typeQuery(container);
      const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement;
      expect(scroller).toBeInTheDocument();
      scroller.scrollTop = 500;

      // A replacement query with an equal-sized result set must scroll back
      // to the first hit.
      const input = container.querySelector('input[type="search"]') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'other' } });
      rerender(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      expect(scroller.scrollTop).toBe(0);
    });
  });

  describe('continuation paging (issue #1662)', () => {
    function makeResults(total: number, prefix = 'cfi') {
      return Array.from({ length: total }, (_, i) => ({
        cfi: `${prefix}${i}`,
        cfiRange: `${prefix}${i}`,
        excerpt: `result ${i} excerpt`,
        chapterTitle: `Chapter ${i}`,
      }));
    }

    it('shows the first-page wording and a load-more action when more is unknown', () => {
      mockUseReaderSearch.mockReturnValue(
        mockSearchState({ results: makeResults(50), hasMore: true }),
      );
      render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'test' } });

      expect(screen.getByText('reader.searchMatchesFirstPage')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'reader.searchLoadMore' })).toBeInTheDocument();
    });

    it('shows an exact total and no load-more action when the spine is exhausted', () => {
      mockUseReaderSearch.mockReturnValue(
        mockSearchState({ results: makeResults(50), hasMore: false }),
      );
      render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'test' } });

      expect(screen.getByText('reader.searchMatches')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'reader.searchLoadMore' }),
      ).not.toBeInTheDocument();
    });

    it('numbers later pages with the page offset and shows the range wording', () => {
      mockUseReaderSearch.mockReturnValue(
        mockSearchState({ results: makeResults(2, 'p2-'), hasMore: true, pageOffset: 50 }),
      );
      render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'test' } });

      expect(screen.getByText('reader.searchMatchesRange')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Search result 51: Chapter 0' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Search result 52: Chapter 1' }),
      ).toBeInTheDocument();
    });

    it('invokes loadMore from the continuation action', () => {
      const loadMore = vi.fn();
      mockUseReaderSearch.mockReturnValue(
        mockSearchState({ results: makeResults(50), hasMore: true, loadMore }),
      );
      render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'test' } });

      fireEvent.click(screen.getByRole('button', { name: 'reader.searchLoadMore' }));
      expect(loadMore).toHaveBeenCalledTimes(1);
    });

    it('shows the incomplete note when sections were skipped', () => {
      mockUseReaderSearch.mockReturnValue(
        mockSearchState({ results: makeResults(3), incomplete: true }),
      );
      render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'test' } });

      expect(screen.getByText('reader.searchIncomplete')).toBeInTheDocument();
    });

    it('shows the incomplete note alongside the zero-hit empty state (PR Lens #1670)', () => {
      // Skipped sections + zero hits in the loaded ones must not read as a
      // complete search with no matches: the note renders outside the
      // results.length > 0 branch for exactly this case.
      mockUseReaderSearch.mockReturnValue(mockSearchState({ results: [], incomplete: true }));
      render(
        <SearchPanel
          isOpen
          book={mockBook}
          onClose={mockOnClose}
          onNavigate={mockOnNavigate}
          t={mockT}
        />,
      );
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'test' } });

      expect(screen.getByText('reader.searchIncomplete')).toBeInTheDocument();
      expect(screen.getByText('reader.searchNoResults')).toBeInTheDocument();
    });
  });
});

// Issue #1656 acceptance: with the real search state machine behind the
// panel, a stale generation's hits must never render or navigate while a
// replacement query is pending.
describe('SearchPanel stale-generation integration (issue #1656)', () => {
  const mockOnClose = vi.fn();
  const mockOnNavigate = vi.fn();
  const mockT = vi.fn((key: string) => key);
  const mockUseReaderSearch = useReaderSearchHook.useReaderSearch as unknown as ReturnType<
    typeof vi.fn
  >;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('stale results never render or navigate while the replacement query is pending', async () => {
    const realModule = await vi.importActual<typeof useReaderSearchHook>(
      '../../hooks/useReaderSearch',
    );
    mockUseReaderSearch.mockImplementation(realModule.useReaderSearch);

    const resolvers: Array<() => void> = [];
    const section = {
      load: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      ),
      find: (q: string) => [{ cfi: `hit-${q}`, excerpt: `passage ${q}` }],
      unload: vi.fn(),
      href: 'chapter1.xhtml',
    };
    const deferredBook = {
      sections: new Map([[section.href, section]]),
      load: vi.fn(),
      navigation: { toc: [{ label: 'Chapter 1', href: 'chapter1.xhtml' }] },
    } as unknown as Book;

    render(
      <SearchPanel
        isOpen
        book={deferredBook}
        onClose={mockOnClose}
        onNavigate={mockOnNavigate}
        t={mockT}
      />,
    );

    const input = screen.getByRole('searchbox');

    vi.useFakeTimers();
    // Generation A: debounce fires, its worker awaits the deferred load.
    fireEvent.change(input, { target: { value: 'alice' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(section.load).toHaveBeenCalledTimes(1);

    // Replace the query: B opens a new generation, A becomes stale.
    fireEvent.change(input, { target: { value: 'bob' } });
    await act(async () => {
      for (const resolve of resolvers.splice(0)) resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // A settled without publishing: no result buttons exist to navigate.
    expect(screen.queryByRole('button', { name: /searchResultLabel/ })).toBeNull();
    expect(mockOnNavigate).not.toHaveBeenCalled();
    expect(section.unload).toHaveBeenCalled();

    // B's debounce fires and awaits a fresh load; releasing it publishes
    // only B's own hit.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () => {
      for (const resolve of resolvers.splice(0)) resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    vi.useRealTimers();

    const bobButton = await screen.findByRole('button', { name: /searchResultLabel/ });
    fireEvent.click(bobButton);
    expect(mockOnNavigate).toHaveBeenCalledTimes(1);
    expect(mockOnNavigate).toHaveBeenCalledWith('hit-bob');
  });
});
