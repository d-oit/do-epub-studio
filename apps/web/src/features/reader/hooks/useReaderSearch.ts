import { useState, useEffect, useRef } from 'react';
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

const DEBOUNCE_MS = 250;
const MAX_RESULTS = 50;
const MAX_INPUT_LEN = 120;
const MIN_QUERY_LEN = 2;
const SNIPPET_EXCERPT_MAX = 2000;
const MAX_CONCURRENT = 4;

export function useReaderSearch(book: Book | null, query: string) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const cancelledRef = useRef(false);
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
    // a detached book (issue #1656).
    const mySeq = ++seqRef.current;

    if (!book || trimmed.length < MIN_QUERY_LEN) {
      setResults([]);
      setIsSearching(false);
      setError(null);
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
        setError(translateRef.current('reader.searchUnavailable'));
        setIsSearching(false);
        return;
      }
      void (async (): Promise<void> => {
        try {
          const collected: Array<{ cfi: string; excerpt: string; href: string }> = [];
          let index = 0;
          const isStale = (): boolean => cancelledRef.current || mySeq !== seqRef.current;

          const worker = async (): Promise<void> => {
            if (!book) return;
            while (index < items.length && collected.length < MAX_RESULTS) {
              if (isStale()) return;
              const item = items[index++];
              if (!item) break;
              const loader = book.load.bind(book);
              try {
                await item.load(loader);
                if (isStale()) return;
                const matches = item.find(trimmed);
                for (const m of matches) {
                  if (collected.length >= MAX_RESULTS) break;
                  collected.push({ ...m, href: item.href });
                }
              } catch (err) {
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
            }
          };

          const workerCount = Math.min(MAX_CONCURRENT, items.length);
          await Promise.all(Array.from({ length: workerCount }, () => worker()));

          if (isStale()) return;

          const processed: SearchResult[] = collected.map((result) => ({
            cfi: result.cfi,
            cfiRange: result.cfi,
            excerpt: result.excerpt,
            chapterTitle: findChapterTitle(toc, result.href),
          }));

          setResults(processed);
          logClientEvent({
            level: 'info',
            event: 'reader-search-complete',
            traceId: createTraceId(),
            metadata: {
              queryLength: trimmed.length,
              matches: processed.length,
              ms: Date.now() - startedAt,
            },
          });
        } catch (err) {
          if (cancelledRef.current || mySeq !== seqRef.current) return;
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

  return { results, isSearching, error };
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
