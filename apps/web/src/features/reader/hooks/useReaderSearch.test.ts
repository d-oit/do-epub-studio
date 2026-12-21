import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useReaderSearch, highlightRanges } from './useReaderSearch';
import type { Book } from '@intity/epub-js';

interface MockSection {
  load: (loader: unknown) => Promise<void>;
  find: (query: string) => Array<{ cfi: string; excerpt: string }>;
  unload: () => void;
  href: string;
}

function makeMockBook(overrides?: {
  findResult?: (q: string) => Array<{ cfi: string; excerpt: string }>;
}) {
  const findResult = overrides?.findResult ?? (() => []);
  const section: MockSection = {
    load: vi.fn().mockResolvedValue(undefined),
    find: findResult,
    unload: vi.fn(),
    href: 'chapter1.xhtml',
  };
  return {
    sections: new Map([[section.href, section]]),
    load: vi.fn(),
    navigation: {
      toc: [{ label: 'Chapter 1', href: 'chapter1.xhtml' }],
    },
  } as unknown as Book;
}

describe('useReaderSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty results for empty query', () => {
    const mockBook = makeMockBook();
    const { result } = renderHook(() => useReaderSearch(mockBook, ''));
    expect(result.current.results).toEqual([]);
    expect(result.current.isSearching).toBe(false);
  });

  it('searches and returns results after debounce', async () => {
    vi.useFakeTimers();
    const mockBook = makeMockBook({
      findResult: (q) => (q === 'fox' ? [{ cfi: 'cfi1', excerpt: 'the fox jumps' }] : []),
    });
    const { result } = renderHook(() => useReaderSearch(mockBook, 'fox'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    vi.useRealTimers();
    await waitFor(() => expect(result.current.results.length).toBe(1), { timeout: 5000 });
    expect(result.current.isSearching).toBe(false);
    expect(result.current.results[0]).toMatchObject({
      cfi: 'cfi1',
      excerpt: 'the fox jumps',
      chapterTitle: 'Chapter 1',
    });
  });

  it('handles section load failure without crashing', async () => {
    vi.useFakeTimers();
    const mockBook = {
      sections: new Map([
        [
          'broken.xhtml',
          {
            load: vi.fn().mockRejectedValue(new Error('network')),
            find: vi.fn(),
            unload: vi.fn(),
            href: 'broken.xhtml',
          },
        ],
      ]),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;
    const { result } = renderHook(() => useReaderSearch(mockBook, 'fox'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    expect(result.current.results).toEqual([]);
  });

  it('also searches the dist build shape (`.each` spine) — GOAP-295 fallback', async () => {
    vi.useFakeTimers();
    const section: MockSection = {
      load: vi.fn().mockResolvedValue(undefined),
      find: (q) => (q === 'fox' ? [{ cfi: 'cfi9', excerpt: 'the fox' }] : []),
      unload: vi.fn(),
      href: 'chapter1.xhtml',
    };
    const mockBook = {
      spine: {
        each: (callback: (item: MockSection) => void) => callback(section),
      },
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;
    const { result } = renderHook(() => useReaderSearch(mockBook, 'fox'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.results.length).toBe(1), { timeout: 5000 });
    expect(result.current.results[0]).toMatchObject({ cfi: 'cfi9', excerpt: 'the fox' });
  });
});

describe('bounded concurrency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('limits concurrent loads to MAX_CONCURRENT (4) with 10 spine items', async () => {
    let concurrentLoads = 0;
    let peakConcurrent = 0;

    const sections: MockSection[] = Array.from({ length: 10 }, (_, i) => ({
      load: vi.fn(() => {
        concurrentLoads++;
        peakConcurrent = Math.max(peakConcurrent, concurrentLoads);
        return Promise.resolve().then(() => {
          concurrentLoads--;
        });
      }),
      find: vi.fn(() => []),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));

    const book = {
      sections: new Map(sections.map((item) => [item.href, item])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;

    vi.useFakeTimers();
    const { result } = renderHook(() => useReaderSearch(book, 'hello'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    // Workers start synchronously inside the debounce callback; 4 workers each call load()
    expect(peakConcurrent).toBeLessThanOrEqual(4);
    expect(peakConcurrent).toBe(4);

    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
  });

  it('pages the first 50 hits in spine order and offers continuation (issue #1662)', async () => {
    let loadCount = 0;

    const sections: MockSection[] = Array.from({ length: 100 }, (_, i) => ({
      load: vi.fn(() => {
        loadCount++;
        return Promise.resolve();
      }),
      find: vi.fn(() => [{ cfi: `cfi${i}`, excerpt: `match ${i}` }]),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));

    const book = {
      sections: new Map(sections.map((item) => [item.href, item])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;

    vi.useFakeTimers();
    const { result } = renderHook(() => useReaderSearch(book, 'match'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    expect(result.current.results).toHaveLength(50);
    // Bounded queued work: only the chunks needed to fill the page loaded.
    expect(loadCount).toBeLessThanOrEqual(54);
    // Spine order, not resolution order: the page holds cfi0..cfi49.
    expect(result.current.results[0]?.cfi).toBe('cfi0');
    expect(result.current.results[49]?.cfi).toBe('cfi49');
    expect(result.current.hasMore).toBe(true);
    expect(result.current.pageOffset).toBe(0);
  });

  it('cancels previous search when a new one starts', async () => {
    let loadCount = 0;
    const sections: MockSection[] = Array.from({ length: 10 }, (_, i) => ({
      load: vi.fn(() => {
        loadCount++;
        return Promise.resolve();
      }),
      find: vi.fn(() => []),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));

    const book = {
      sections: new Map(sections.map((item) => [item.href, item])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;

    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ q }) => useReaderSearch(book, q), {
      initialProps: { q: 'first' },
    });

    // Start first search — 4 workers begin loading
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const firstSearchLoads = loadCount;

    // Start a new search while old one is in-flight — old search gets cancelled
    await act(async () => {
      rerender({ q: 'second' });
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    // The new search ran and loaded sections
    expect(loadCount).toBeGreaterThan(firstSearchLoads);
  });

  it('always calls unload on every loaded section (finally block)', async () => {
    const resolvers = new Map<number, () => void>();
    const sections: MockSection[] = Array.from({ length: 6 }, (_, i) => ({
      load: vi.fn(
        () =>
          new Promise<void>((r) => {
            resolvers.set(i, r);
          }),
      ),
      find: vi.fn(() => []),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));

    const book = {
      sections: new Map(sections.map((item) => [item.href, item])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;

    vi.useFakeTimers();
    const { result } = renderHook(() => useReaderSearch(book, 'test'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    // The first four workers are parked on a pending `load` (MAX_CONCURRENT=4);
    // sections 5 and 6 are only reached once those loads resolve.
    expect(resolvers.size).toBe(4);

    // Release the first four loads inside act() so the workers' continuations —
    // `find`, `unload`, and picking up the next section — settle within React's
    // act scope. Each released worker then parks on section 5 or 6.
    await act(async () => {
      for (const resolve of resolvers.values()) resolve();
      await Promise.resolve();
    });

    // The freed workers started the remaining two sections.
    expect(resolvers.size).toBe(6);

    // Release the last two loads and let the search reach its terminal state.
    await act(async () => {
      for (const resolve of resolvers.values()) resolve();
      await Promise.resolve();
    });

    vi.useRealTimers();
    await waitFor(
      () => {
        expect(result.current.isSearching).toBe(false);
      },
      { timeout: 5000 },
    );

    sections.forEach((section) => {
      expect(section.unload).toHaveBeenCalled();
    });
  });
});

describe('highlightRanges', () => {
  it('returns empty array for empty excerpt', () => {
    expect(highlightRanges('', 'fox')).toEqual([]);
  });

  it('returns single non-hit part for empty query', () => {
    expect(highlightRanges('hello', '')).toEqual([{ text: 'hello', hit: false }]);
  });

  it('marks matching substring as hit', () => {
    const parts = highlightRanges('the fox jumps', 'fox');
    expect(parts).toEqual([
      { text: 'the ', hit: false },
      { text: 'fox', hit: true },
      { text: ' jumps', hit: false },
    ]);
  });

  it('marks multiple matches', () => {
    const parts = highlightRanges('fox and fox', 'fox');
    expect(parts.filter((p) => p.hit)).toHaveLength(2);
  });

  it('marks Arabic matches inside a mixed Latin/RTL excerpt (issue #1491)', () => {
    const excerpt = 'The title reads \u0643\u062a\u0627\u0628 in the original.';
    const parts = highlightRanges(excerpt, '\u0643\u062a\u0627\u0628');
    expect(parts.filter((p) => p.hit)).toHaveLength(1);
    expect(parts.find((p) => p.hit)?.text).toBe('\u0643\u062a\u0627\u0628');
    expect(parts.map((p) => p.text).join('')).toBe(excerpt);
  });

  it('marks CJK matches and keeps the joined output identical to the input', () => {
    const excerpt = 'The chapter \u7b2c\u4e00\u7ae0 covers basics.';
    const parts = highlightRanges(excerpt, '\u7b2c\u4e00\u7ae0');
    expect(parts.filter((p) => p.hit)).toHaveLength(1);
    expect(parts.find((p) => p.hit)?.text).toBe('\u7b2c\u4e00\u7ae0');
    expect(parts.map((p) => p.text).join('')).toBe(excerpt);
  });
});

describe('mixed-script reader search (issue #1491)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('finds an Arabic query in a Latin/Arabic chapter and preserves the RTL excerpt', async () => {
    vi.useFakeTimers();
    const excerpt =
      'The quote \u0627\u0642\u062a\u0628\u0627\u0633 \u0639\u0631\u0628\u064a is preserved verbatim.';
    const mockBook = makeMockBook({
      findResult: (q) =>
        q === '\u0627\u0642\u062a\u0628\u0627\u0633' ? [{ cfi: 'cfi-ar', excerpt }] : [],
    });
    const { result } = renderHook(() =>
      useReaderSearch(mockBook, '\u0627\u0642\u062a\u0628\u0627\u0633'),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();

    await waitFor(() => expect(result.current.results.length).toBe(1), { timeout: 5000 });
    expect(result.current.results[0]).toMatchObject({
      cfi: 'cfi-ar',
      excerpt,
      chapterTitle: 'Chapter 1',
    });
    expect(result.current.results[0]?.excerpt).toContain(
      '\u0627\u0642\u062a\u0628\u0627\u0633 \u0639\u0631\u0628\u064a',
    );
  });

  it('finds a CJK query in a Japanese chapter', async () => {
    vi.useFakeTimers();
    const excerpt = '\u7b2c\u4e00\u7ae0 \u306f\u57fa\u672c\u3092\u8aac\u660e\u3059\u308b\u3002';
    const mockBook = makeMockBook({
      findResult: (q) => (q === '\u57fa\u672c' ? [{ cfi: 'cfi-ja', excerpt }] : []),
    });
    const { result } = renderHook(() => useReaderSearch(mockBook, '\u57fa\u672c'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();

    await waitFor(() => expect(result.current.results.length).toBe(1), { timeout: 5000 });
    expect(result.current.results[0]?.excerpt).toContain('\u57fa\u672c');
    expect(result.current.results[0]?.chapterTitle).toBe('Chapter 1');
  });

  it('highlightRanges keeps grapheme order across an RTL/LTR boundary', () => {
    const excerpt = '\u0627\u0644\u0643\u062a\u0627\u0628 book \u0627\u0644\u0641\u0635\u0644';
    const parts = highlightRanges(excerpt, '\u0627\u0644\u0643\u062a\u0627\u0628');
    expect(parts.filter((p) => p.hit)).toHaveLength(1);
    expect(parts.map((p) => p.text).join('')).toBe(excerpt);
  });
});

// Issue #1656: reset paths (clear, shorten, detach) used to return without
// advancing the search generation, and an empty spine returned from inside
// the debounce callback without settling — leaving isSearching stuck true
// and letting an in-flight section load publish stale CFIs after a reset.
describe('generation invalidation on reset paths (issue #1656)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** A one-section book whose `load` is held until every release fires. */
  function makeDeferredBook() {
    const resolvers: Array<() => void> = [];
    const section: MockSection = {
      load: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      ),
      find: (q: string) => [{ cfi: `hit-${q}`, excerpt: `excerpt for ${q}` }],
      unload: vi.fn(),
      href: 'chapter1.xhtml',
    };
    const book = {
      sections: new Map([[section.href, section]]),
      load: vi.fn(),
      navigation: { toc: [{ label: 'Chapter 1', href: 'chapter1.xhtml' }] },
    } as unknown as Book;
    return {
      book,
      section,
      releaseAll: () => {
        for (const resolve of resolvers.splice(0)) resolve();
      },
    };
  }

  it('settles an empty spine after the debounce and searches a valid book later', async () => {
    vi.useFakeTimers();
    const emptyBook = {
      sections: new Map(),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;
    const { result, rerender } = renderHook(
      ({ book, q }: { book: Book | null; q: string }) => useReaderSearch(book, q),
      { initialProps: { book: emptyBook, q: 'alice' } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    // Settled — not stuck busy. Unavailable content is an error state,
    // distinguishable from a successful zero-hit search.
    expect(result.current.isSearching).toBe(false);
    expect(result.current.results).toEqual([]);
    expect(result.current.error).toBe('Search is unavailable for this book');

    // A later valid book searches cleanly and clears the error.
    const validBook = makeMockBook({
      findResult: (q) => (q === 'alice' ? [{ cfi: 'cfi1', excerpt: 'alice here' }] : []),
    });
    await act(async () => {
      rerender({ book: validBook, q: 'alice' });
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.results.length).toBe(1), { timeout: 5000 });
    expect(result.current.error).toBeNull();
    expect(result.current.isSearching).toBe(false);
  });

  it('discards an in-flight section load when the query is cleared', async () => {
    vi.useFakeTimers();
    const { book, section, releaseAll } = makeDeferredBook();
    const { result, rerender } = renderHook(
      ({ book, q }: { book: Book | null; q: string }) => useReaderSearch(book, q),
      { initialProps: { book, q: 'alice' } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current.isSearching).toBe(true);

    // Clear the query while the section load is still pending.
    await act(async () => {
      rerender({ book, q: '' });
      await Promise.resolve();
    });
    expect(result.current.results).toEqual([]);
    expect(result.current.isSearching).toBe(false);
    expect(result.current.error).toBeNull();

    // The stale generation must publish nothing after its load resolves.
    await act(async () => {
      releaseAll();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.results).toEqual([]);
    expect(result.current.isSearching).toBe(false);
    expect(section.unload).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('discards an in-flight section load when the book detaches', async () => {
    vi.useFakeTimers();
    const { book, releaseAll } = makeDeferredBook();
    // Annotated so renderHook's Props include `null` — inference from the
    // bare `book` variable alone narrows rerender() to `Book`.
    const initialProps: { book: Book | null; q: string } = { book, q: 'alice' };
    const { result, rerender } = renderHook(
      ({ book, q }: { book: Book | null; q: string }) => useReaderSearch(book, q),
      { initialProps },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    await act(async () => {
      rerender({ book: null, q: 'alice' });
      await Promise.resolve();
    });
    expect(result.current.results).toEqual([]);
    expect(result.current.isSearching).toBe(false);

    await act(async () => {
      releaseAll();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.results).toEqual([]);
    expect(result.current.error).toBeNull();
    vi.useRealTimers();
  });

  it('a reset generation cannot end the next search or overwrite its hits', async () => {
    vi.useFakeTimers();
    const { book, releaseAll } = makeDeferredBook();
    const { result, rerender } = renderHook(
      ({ book, q }: { book: Book | null; q: string }) => useReaderSearch(book, q),
      { initialProps: { book, q: 'alice' } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current.isSearching).toBe(true);

    // Reset through the cleared-query path, then start B.
    await act(async () => {
      rerender({ book, q: '' });
      await Promise.resolve();
    });
    await act(async () => {
      rerender({ book, q: 'bob' });
      await Promise.resolve();
    });
    expect(result.current.isSearching).toBe(true);

    // A settles while B's debounce is still pending: A must not end B's
    // busy state, and A's results must not appear.
    await act(async () => {
      releaseAll();
      await Promise.resolve();
    });
    expect(result.current.isSearching).toBe(true);
    expect(result.current.results).toEqual([]);

    // B's debounce fires and its worker awaits a fresh section load.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await act(async () => {
      releaseAll();
      await Promise.resolve();
    });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    expect(result.current.results.map((r) => r.cfi)).toEqual(['hit-bob']);
  });

  it('unmount mid-flight publishes nothing and still unloads the section', async () => {
    vi.useFakeTimers();
    const { book, section, releaseAll } = makeDeferredBook();
    const { unmount } = renderHook(
      ({ book, q }: { book: Book | null; q: string }) => useReaderSearch(book, q),
      { initialProps: { book, q: 'alice' } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    unmount();
    await act(async () => {
      releaseAll();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(section.unload).toHaveBeenCalled();
    vi.useRealTimers();
  });
});

// Issue #1662: spine-order paging with a section + within-section continuation
// cursor. Resolution order must never change which passages land on page one,
// and a stale continuation must never publish into a newer generation.
describe('spine-order pagination (issue #1662)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeBook(sectionCount: number, matchesPerSection: (i: number) => number) {
    const sections: MockSection[] = Array.from({ length: sectionCount }, (_, i) => ({
      load: vi.fn(() => Promise.resolve()),
      find: vi.fn(() =>
        Array.from({ length: matchesPerSection(i) }, (_, m) => ({
          cfi: `cfi-${i}-${m}`,
          excerpt: `section ${i} match ${m}`,
        })),
      ),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));
    const book = {
      sections: new Map(sections.map((s) => [s.href, s])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;
    return { book, sections };
  }

  async function runSearch(book: Book, query = 'match') {
    vi.useFakeTimers();
    const utils = renderHook(() => useReaderSearch(book, query));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    vi.useRealTimers();
    await waitFor(() => expect(utils.result.current.isSearching).toBe(false), { timeout: 5000 });
    return utils;
  }

  async function flushMicrotasks(rounds = 30) {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  }

  it('keeps the first page identical when chapters resolve in reverse order', async () => {
    // Later sections resolve sooner, so completion order is the reverse of
    // spine order inside every chunk.
    const sections: MockSection[] = Array.from({ length: 60 }, (_, i) => ({
      load: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 60 - i);
          }),
      ),
      find: vi.fn(() => [{ cfi: `cfi${i}`, excerpt: `match ${i}` }]),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));
    const book = {
      sections: new Map(sections.map((s) => [s.href, s])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;

    vi.useFakeTimers();
    const { result } = renderHook(() => useReaderSearch(book, 'match'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await vi.advanceTimersByTimeAsync(5000);
    });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    expect(result.current.results.map((r) => r.cfi)).toEqual(
      Array.from({ length: 50 }, (_, i) => `cfi${i}`),
    );
    expect(result.current.hasMore).toBe(true);
  });

  it('reports an exact total below the page size with no continuation', async () => {
    const { book } = makeBook(49, () => 1);
    const { result } = await runSearch(book);
    expect(result.current.results).toHaveLength(49);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.pageOffset).toBe(0);
  });

  it('claims no more results on exactly 50 hits', async () => {
    const { book } = makeBook(50, () => 1);
    const { result } = await runSearch(book);
    expect(result.current.results).toHaveLength(50);
    expect(result.current.hasMore).toBe(false);
  });

  it('pages 51 hits so every match appears exactly once across pages', async () => {
    const { book } = makeBook(51, () => 1);
    const { result } = await runSearch(book);
    expect(result.current.results).toHaveLength(50);
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      result.current.loadMore();
      await flushMicrotasks();
    });
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    expect(result.current.results.map((r) => r.cfi)).toEqual(['cfi-50-0']);
    expect(result.current.pageOffset).toBe(50);
    expect(result.current.hasMore).toBe(false);
  });

  it('continues within one chapter when a single section holds 51 hits', async () => {
    const { book } = makeBook(2, (i) => (i === 0 ? 51 : 1));
    const { result } = await runSearch(book);
    expect(result.current.results).toHaveLength(50);
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      result.current.loadMore();
      await flushMicrotasks();
    });
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    // Page two holds the 51st hit of chapter one plus chapter two's hit.
    expect(result.current.results.map((r) => r.cfi)).toEqual(['cfi-0-50', 'cfi-1-0']);
    expect(result.current.pageOffset).toBe(50);
    expect(result.current.hasMore).toBe(false);
  });

  it('walks every match exactly once across three pages', async () => {
    const { book } = makeBook(120, () => 1);
    const { result } = await runSearch(book);
    const seen: string[] = result.current.results.map((r) => r.cfi);
    expect(seen).toHaveLength(50);

    for (let page = 0; page < 2; page += 1) {
      await act(async () => {
        result.current.loadMore();
        await flushMicrotasks();
      });
      await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
      seen.push(...result.current.results.map((r) => r.cfi));
    }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => `cfi-${i}-0`));
    expect(result.current.hasMore).toBe(false);
    expect(result.current.pageOffset).toBe(100);
  });

  it('reports skipped sections as incomplete while paging the rest in order', async () => {
    const { book, sections } = makeBook(3, () => 2);
    const broken = sections[1];
    if (broken) broken.load = vi.fn(() => Promise.reject(new Error('network')));
    const { result } = await runSearch(book);
    expect(result.current.incomplete).toBe(true);
    expect(result.current.results.map((r) => r.cfi)).toEqual([
      'cfi-0-0',
      'cfi-0-1',
      'cfi-2-0',
      'cfi-2-1',
    ]);
    expect(result.current.hasMore).toBe(false);
  });

  it('resolves a stale continuation after a new query without publishing it', async () => {
    const resolvers: Array<() => void> = [];
    let inFlight = 0;
    let peak = 0;
    const sections: MockSection[] = Array.from({ length: 6 }, (_, i) => ({
      load: vi.fn(() => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        return new Promise<void>((resolve) => {
          resolvers.push(() => {
            inFlight -= 1;
            resolve();
          });
        });
      }),
      find: vi.fn((q: string) =>
        Array.from({ length: 20 }, (_, m) => ({
          cfi: `hit-${q}-${i}-${m}`,
          excerpt: `passage ${q} ${i} ${m}`,
        })),
      ),
      unload: vi.fn(),
      href: `ch${i}.xhtml`,
    }));
    const book = {
      sections: new Map(sections.map((s) => [s.href, s])),
      load: vi.fn(),
      navigation: { toc: [] },
    } as unknown as Book;

    const releaseAll = async () => {
      await act(async () => {
        for (const release of resolvers.splice(0)) release();
        await flushMicrotasks();
      });
    };

    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ q }) => useReaderSearch(book, q), {
      initialProps: { q: 'alice' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    for (let guard = 0; guard < 10 && result.current.results.length === 0; guard += 1) {
      await releaseAll();
    }
    expect(result.current.results).toHaveLength(50);
    expect(result.current.hasMore).toBe(true);
    const pageOne = result.current.results;

    // Start a continuation; its next chunk parks on deferred loads.
    await act(async () => {
      result.current.loadMore();
      await flushMicrotasks();
    });
    expect(result.current.isSearching).toBe(true);
    expect(resolvers.length).toBeGreaterThan(0);

    // A new query opens a new generation while the continuation is in flight.
    await act(async () => {
      rerender({ q: 'bob' });
      await flushMicrotasks();
    });
    // Releasing the stale continuation's loads must publish nothing.
    await releaseAll();
    expect(result.current.results).toEqual(pageOne);
    for (const section of sections) expect(section.unload).toHaveBeenCalled();

    // Bob's own search runs and publishes only bob's hits.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    for (
      let guard = 0;
      guard < 10 && (result.current.results[0]?.cfi.startsWith('hit-alice') ?? true);
      guard += 1
    ) {
      await releaseAll();
    }
    vi.useRealTimers();
    await waitFor(() => expect(result.current.isSearching).toBe(false), { timeout: 5000 });
    expect(result.current.results.length).toBeGreaterThan(0);
    expect(result.current.results[0]?.cfi.startsWith('hit-bob')).toBe(true);
    // The concurrency cap held throughout, stale continuation included.
    expect(peak).toBeLessThanOrEqual(4);
  });
});
