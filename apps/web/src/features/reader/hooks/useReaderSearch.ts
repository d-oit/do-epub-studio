import { useState, useEffect, useRef, useCallback } from 'react';
import type { Book, NavItem } from '@intity/epub-js';
import { createTraceId } from '@do-epub-studio/shared';
import { useTranslation } from '../../../hooks/useTranslation';
import { logClientEvent } from '../../../lib/client-logger';
import { collectSpineSections } from '../../../lib/epub-sections';

export interface SearchResult {
  cfi: string;
  cfiRange: string;
  excerpt: string;
  chapterTitle?: string;
}

interface SpineSection {
  load: (loader: unknown) => Promise<void>;
  find: (query: string) => Array<{ cfi: string; excerpt: string }>;
  unload: () => void;
  href: string;
}

interface SectionMatch {
  cfi: string;
  excerpt: string;
}

/**
 * Pager state for one search generation (issue #1662). Sections load in
 * chunks of at most MAX_CONCURRENT and matches are paged strictly in spine
 * order, then in section match order — so the first page always holds the
 * same first PAGE_SIZE passages in reading order no matter which chapter
 * resolves first. `cursor` is the section + within-section position of the
 * next unpaged match; it is the continuation cursor.
 */
interface Pager {
  book: Book;
  items: SpineSection[];
  toc: NavItem[];
  query: string;
  sectionMatches: Map<number, SectionMatch[]>;
  cursor: { section: number; match: number };
  nextChunk: number;
  exhausted: boolean;
  incomplete: boolean;
  /** Matches paged before the currently published page. */
  offset: number;
  /** Length of the currently published page. */
  pageLength: number;
  isStale: () => boolean;
}

const DEBOUNCE_MS = 250;
const PAGE_SIZE = 50;
const MAX_INPUT_LEN = 120;
const MIN_QUERY_LEN = 2;
const SNIPPET_EXCERPT_MAX = 2000;
const MAX_CONCURRENT = 4;

export function useReaderSearch(book: Book | null, query: string) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [pageOffset, setPageOffset] = useState(0);
  const seqRef = useRef(0);
  const cancelledRef = useRef(false);
  const pagerRef = useRef<Pager | null>(null);
  // Synchronous guard: React state updates are async, so two activations in
  // the same render would both pass an isSearching check.
  const loadingMoreRef = useRef(false);
  const { t } = useTranslation();
  // The search effect must not restart on a locale change, so the effect
  // reads the translator through a ref and keeps `[book, query]` as its
  // only dependencies.
  const translateRef = useRef(t);
  useEffect(() => {
    translateRef.current = t;
  }, [t]);

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  useEffect(() => {
    const trimmed = query.trim().slice(0, MAX_INPUT_LEN);

    // Every dependency transition opens a new generation — including the
    // reset paths below. They used to return without advancing seqRef, so
    // an in-flight generation stayed current and published old matches
    // (and its own busy/settled state) after a clear, a shortened query or
    // a detached book (issue #1656). The pager is generation-scoped too:
    // a query, book or revision change resets the continuation cursor.
    const mySeq = ++seqRef.current;
    pagerRef.current = null;
    loadingMoreRef.current = false;

    if (!book || trimmed.length < MIN_QUERY_LEN) {
      setResults([]);
      setIsSearching(false);
      setError(null);
      setHasMore(false);
      setIncomplete(false);
      setPageOffset(0);
      return;
    }

    setIsSearching(true);
    setError(null);
    const timeoutId = setTimeout(() => {
      if (cancelledRef.current || mySeq !== seqRef.current) return;
      const startedAt = Date.now();
      // The loaded book exposes its sections as `book.sections` in the ESM
      // build Vite serves; `book.spine` exists only in the bundled dist build.
      // Reading a single field silently disabled search (GOAP-295), so use the
      // shared normalizer.
      const items = collectSpineSections<SpineSection>(book);
      const toc = (book.navigation?.toc as NavItem[] | undefined) ?? [];
      if (items.length === 0) {
        // An empty spine is unavailable content, not a zero-hit search:
        // settle visibly so the panel never keeps waiting on a request that
        // cannot start, and a later valid book searches cleanly (issue #1656).
        setResults([]);
        setHasMore(false);
        setIncomplete(false);
        setPageOffset(0);
        setError(translateRef.current('reader.searchUnavailable'));
        setIsSearching(false);
        return;
      }
      const pager: Pager = {
        book,
        items,
        toc,
        query: trimmed,
        sectionMatches: new Map(),
        cursor: { section: 0, match: 0 },
        nextChunk: 0,
        exhausted: false,
        incomplete: false,
        offset: 0,
        pageLength: 0,
        isStale: () => cancelledRef.current || mySeq !== seqRef.current,
      };
      pagerRef.current = pager;
      void (async (): Promise<void> => {
        try {
          const page = await collectPage(pager, PAGE_SIZE);
          if (pager.isStale()) return;
          pager.pageLength = page.length;
          setResults(page);
          setPageOffset(pager.offset);
          publishFlags(pager, setHasMore, setIncomplete);
          logClientEvent({
            level: 'info',
            event: 'reader-search-complete',
            traceId: createTraceId(),
            metadata: {
              queryLength: trimmed.length,
              matches: page.length,
              ms: Date.now() - startedAt,
            },
          });
        } catch (err) {
          if (pager.isStale()) return;
          const e = err as Error;
          const message = e.message || 'Search failed';
          setError(message);
          logClientEvent({
            level: 'error',
            event: 'reader-search-failed',
            traceId: createTraceId(),
            error: { name: e.name, message },
          });
        } finally {
          if (mySeq === seqRef.current) setIsSearching(false);
        }
      })();
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [book, query]);

  // Continuation action (issue #1662): page the next PAGE_SIZE matches from
  // the stored section + within-section cursor. Only the active page is
  // retained — a successful continuation replaces the published results.
  const loadMore = useCallback(() => {
    const pager = pagerRef.current;
    if (!pager || loadingMoreRef.current || pager.isStale()) return;
    if (pager.cursor.section >= pager.items.length) return;
    loadingMoreRef.current = true;
    const mySeq = seqRef.current;
    setIsSearching(true);
    void (async (): Promise<void> => {
      try {
        const page = await collectPage(pager, PAGE_SIZE);
        if (pager.isStale()) return;
        if (page.length === 0 && pager.exhausted) {
          // The remaining sections held no matches: the current page is the
          // exact total now — keep it and drop the continuation affordance.
          publishFlags(pager, setHasMore, setIncomplete);
          return;
        }
        pager.offset += pager.pageLength;
        pager.pageLength = page.length;
        setResults(page);
        setPageOffset(pager.offset);
        publishFlags(pager, setHasMore, setIncomplete);
      } catch (err) {
        if (pager.isStale()) return;
        const e = err as Error;
        setError(e.message || 'Search failed');
      } finally {
        if (mySeq === seqRef.current) {
          loadingMoreRef.current = false;
          setIsSearching(false);
        }
      }
    })();
  }, []);

  return { results, isSearching, error, hasMore, incomplete, pageOffset, loadMore };
}

/** hasMore is honest uncertainty: unpaged sections remain, not a scanned total. */
function publishFlags(
  pager: Pager,
  setHasMore: (v: boolean) => void,
  setIncomplete: (v: boolean) => void,
): void {
  setHasMore(pager.cursor.section < pager.items.length);
  setIncomplete(pager.incomplete);
}

/**
 * Collect up to `target` matches in reading order from the pager cursor.
 * Loaded sections are drained first; when they run out and the page is not
 * full, the next chunk of at most MAX_CONCURRENT sections loads. Queued work
 * stays bounded when an early chapter is slow: no section beyond the current
 * chunk is ever started ahead of the cursor.
 */
async function collectPage(pager: Pager, target: number): Promise<SearchResult[]> {
  const page: SearchResult[] = [];
  while (page.length < target) {
    while (pager.cursor.section < pager.nextChunk && page.length < target) {
      const i = pager.cursor.section;
      const matches = pager.sectionMatches.get(i) ?? [];
      let m = pager.cursor.match;
      for (; m < matches.length && page.length < target; m += 1) {
        const match = matches[m];
        if (!match) break;
        page.push({
          cfi: match.cfi,
          cfiRange: match.cfi,
          excerpt: match.excerpt,
          chapterTitle: findChapterTitle(pager.toc, pager.items[i]?.href),
        });
      }
      if (m < matches.length) {
        // Page filled mid-section: the cursor stays inside this section.
        pager.cursor = { section: i, match: m };
        return page;
      }
      pager.cursor = { section: i + 1, match: 0 };
    }
    if (page.length >= target) return page;
    if (pager.nextChunk >= pager.items.length) {
      pager.exhausted = true;
      return page;
    }
    const start = pager.nextChunk;
    const end = Math.min(start + MAX_CONCURRENT, pager.items.length);
    await loadChunk(pager, start, end);
    pager.nextChunk = end;
    if (pager.isStale()) return page;
  }
  return page;
}

/** Load one bounded chunk; every started section is unloaded in `finally`. */
async function loadChunk(pager: Pager, start: number, end: number): Promise<void> {
  const loader = pager.book.load.bind(pager.book);
  await Promise.all(
    Array.from({ length: end - start }, (_, k) => start + k).map(async (i) => {
      const item = pager.items[i];
      if (!item) return;
      try {
        await item.load(loader);
        if (pager.isStale()) return;
        pager.sectionMatches.set(i, item.find(pager.query));
      } catch (err) {
        // Skipped sections are reported as incomplete, never silently dropped.
        pager.incomplete = true;
        const e = err as Error;
        logClientEvent({
          level: 'warn',
          event: 'reader-search-section-error',
          traceId: createTraceId(),
          error: { name: e.name, message: e.message },
        });
      } finally {
        item.unload();
      }
    }),
  );
}

export function highlightRanges(
  excerpt: string,
  query: string,
): Array<{ text: string; hit: boolean }> {
  if (!excerpt) return [];
  if (!query) return [{ text: excerpt, hit: false }];

  // Use a literal-substring scan (String.indexOf in a loop) rather than a
  // RegExp constructed from the user's query. The query is untrusted input;
  // we cap the scan to SNIPPET_EXCERPT_MAX characters as a DoS guard
  // (per ADR-034 bounded-input policy).
  const bounded =
    excerpt.length > SNIPPET_EXCERPT_MAX ? excerpt.slice(0, SNIPPET_EXCERPT_MAX) : excerpt;
  const needle = query.length > SNIPPET_EXCERPT_MAX ? query.slice(0, SNIPPET_EXCERPT_MAX) : query;
  const lowerHaystack = bounded.toLowerCase();
  const lowerNeedle = needle.toLowerCase();

  const ranges: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (from < lowerHaystack.length) {
    const idx = lowerHaystack.indexOf(lowerNeedle, from);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + needle.length });
    from = idx + needle.length;
    if (needle.length === 0) break;
  }
  if (ranges.length === 0) return [{ text: bounded, hit: false }];

  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) {
      parts.push({ text: bounded.slice(cursor, r.start), hit: false });
    }
    parts.push({ text: bounded.slice(r.start, r.end), hit: true });
    cursor = r.end;
  }
  if (cursor < bounded.length) {
    parts.push({ text: bounded.slice(cursor), hit: false });
  }
  return parts;
}

function findChapterTitle(toc: NavItem[], href?: string): string | undefined {
  if (!href) return undefined;
  const cleanHref = href.split('#')[0];
  for (const item of toc) {
    if (item.href && (item.href === href || item.href.split('#')[0] === cleanHref)) {
      return item.label;
    }
    if (item.subitems && item.subitems.length > 0) {
      const found = findChapterTitle(item.subitems, href);
      if (found) return found;
    }
  }
  return undefined;
}
