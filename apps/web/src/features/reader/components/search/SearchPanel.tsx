import { useState, useRef, useEffect, useCallback } from 'react';
import { useFocusTrap, Spinner } from '@do-epub-studio/ui';
import { IconButton } from '../../../../components/ui';
import { useReaderSearch, highlightRanges } from '../../hooks/useReaderSearch';
import { useKeyboardShortcut } from '../../../../hooks/useKeyboardShortcut';
import type { Book } from '@intity/epub-js';

interface SearchPanelProps {
  isOpen: boolean;
  book: Book | null;
  onClose: () => void;
  onNavigate: (cfi: string) => void;
  t: (key: string, params?: Record<string, unknown>) => string;
}

const SNIPPET_MAX_CHARS = 240;

function buildSnippet(excerpt: string, query: string): string {
  if (excerpt.length <= SNIPPET_MAX_CHARS) return excerpt;
  const idx = excerpt.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return `${excerpt.slice(0, SNIPPET_MAX_CHARS)}\u2026`;
  const half = Math.floor(SNIPPET_MAX_CHARS / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(excerpt.length, start + SNIPPET_MAX_CHARS);
  const safeStart = Math.max(0, end - SNIPPET_MAX_CHARS);
  return `${safeStart > 0 ? '\u2026' : ''}${excerpt.slice(safeStart, end)}${end < excerpt.length ? '\u2026' : ''}`;
}

interface SnippetPart extends RangePart {
  start: number;
  end: number;
}

type RangePart = { text: string; hit: boolean };

function renderSnippet(excerpt: string, query: string, keyPrefix: string): React.ReactNode {
  const safeExcerpt = excerpt;
  const safeQuery = query.trim();
  if (!safeQuery) {
    return <span key={keyPrefix}>{safeExcerpt}</span>;
  }
  const trimmed = buildSnippet(safeExcerpt, safeQuery);
  const parts = withPositions(trimmed, highlightRanges(trimmed, safeQuery));
  return parts.map((p) =>
    p.hit ? (
      <mark
        key={`${keyPrefix}-${p.start}-${p.end}`}
        className="bg-accent-warning/30 text-foreground rounded-sm px-0.5"
      >
        {p.text}
      </mark>
    ) : (
      <span key={`${keyPrefix}-${p.start}-${p.end}`}>{p.text}</span>
    ),
  );
}

function withPositions(excerpt: string, parts: RangePart[]): SnippetPart[] {
  const out: SnippetPart[] = [];
  let cursor = 0;
  for (const p of parts) {
    const idx = excerpt.indexOf(p.text, cursor);
    if (idx < 0) {
      out.push({ ...p, start: cursor, end: cursor + p.text.length });
      cursor += p.text.length;
    } else {
      out.push({ ...p, start: idx, end: idx + p.text.length });
      cursor = idx + p.text.length;
    }
  }
  return out;
}

export function SearchPanel({ isOpen, book, onClose, onNavigate, t }: SearchPanelProps) {
  const [query, setQuery] = useState('');
  const { results, isSearching, error, hasMore, incomplete, pageOffset, loadMore } =
    useReaderSearch(book, query);
  const panelRef = useRef<HTMLDivElement>(null);
  // Search input is the first focusable element; the focus-trap in
  // @do-epub-studio/ui auto-focuses it. We intentionally avoid autoFocus to
  // honor the jsx-a11y/no-autofocus rule.
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useFocusTrap(isOpen, panelRef);
  useKeyboardShortcut('Escape', onClose, { enabled: isOpen });

  const handleClear = useCallback(() => {
    setQuery('');
    inputRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && query) {
      e.stopPropagation();
      handleClear();
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
    } else if (inputRef.current) {
      inputRef.current.focus();
    }
  }, [isOpen]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // Reset scroll on every new search — even when the replacement result set
  // has the same size — and when a continuation page replaces the active
  // page, so the first hit of the new set is always reachable (issue #1657).
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [query, pageOffset]);

  // After a continuation settles, move focus to the first hit of the new
  // page (or back to the input when the page could not advance) so keyboard
  // users are not dropped when the Load-more button unmounts (issue #1662).
  const [focusAfterLoad, setFocusAfterLoad] = useState(false);
  const handleLoadMore = useCallback(() => {
    setFocusAfterLoad(true);
    loadMore();
  }, [loadMore]);
  useEffect(() => {
    if (!focusAfterLoad || isSearching) return;
    setFocusAfterLoad(false);
    const first = listRef.current?.querySelector<HTMLButtonElement>('button[data-search-result]');
    if (first) first.focus();
    else inputRef.current?.focus();
  }, [focusAfterLoad, isSearching]);

  if (!isOpen) return null;

  // Precise status wording (issue #1662): an exact total only when the spine
  // is exhausted; a full page with more unknown says so instead of claiming
  // a count, and later pages show their own range.
  const statusText = !hasMore
    ? t('reader.searchMatches', { n: pageOffset + results.length })
    : pageOffset === 0
      ? t('reader.searchMatchesFirstPage', { n: results.length })
      : t('reader.searchMatchesRange', {
          start: pageOffset + 1,
          end: pageOffset + results.length,
        });

  // Issue #1662 + PR Lens review on #1670: the incomplete note must render
  // whenever sections were skipped — including the zero-hit case, where the
  // "no results" empty state alone would misreport a partial search as a
  // complete one. Rendered once, outside the results.length > 0 branch.
  const incompleteNote =
    incomplete && query.trim().length >= 2 ? (
      <p className="text-xs text-foreground-muted mb-2 px-1" role="status">
        {t('reader.searchIncomplete')}
      </p>
    ) : null;

  return (
    <div
      ref={panelRef}
      data-container-name="search-panel"
      className="cq cq--search-panel fixed inset-y-0 right-0 w-full sm:w-96 glass-panel z-50 border-l border-border shadow-2xl flex flex-col animate-slide-in-right"
      role="search"
      aria-label={t('reader.search')}
    >
      <div className="p-4 border-b border-border flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">{t('reader.search')}</h2>
        <IconButton onClick={onClose} variant="ghost" aria-label={t('a11y.close')}>
          <svg
            className="w-5 h-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </IconButton>
      </div>

      <div className="p-4 flex flex-col flex-1 overflow-hidden">
        <div className="relative mb-4">
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t('reader.searchPlaceholder')}
            className={`w-full bg-background border border-border rounded-lg px-4 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-accent transition-all ${
              isSearching && query ? 'pr-16' : query || isSearching ? 'pr-10' : 'pr-4'
            }`}
            maxLength={120}
            aria-label={t('reader.searchPlaceholder')}
          />
          {query && (
            <button
              type="button"
              onClick={handleClear}
              aria-label={t('reader.clearSearch')}
              title={t('reader.clearSearch')}
              className={`absolute top-1/2 -translate-y-1/2 flex items-center justify-center rounded-md min-w-[28px] min-h-[28px] p-1 text-foreground-muted hover:text-foreground hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent transition-colors ${
                isSearching ? 'right-9' : 'right-2'
              }`}
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          )}
          {isSearching && (
            <div
              className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center justify-center pointer-events-none"
              role="status"
              aria-live="polite"
            >
              <Spinner size="sm" />
            </div>
          )}
        </div>

        {error && (
          <p className="text-sm text-accent-error mb-2" role="alert">
            {error}
          </p>
        )}

        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto space-y-2 scrollbar-thin"
          aria-live="polite"
        >
          {incompleteNote}
          {query.trim().length >= 2 ? (
            results.length > 0 ? (
              <>
                <p className="cq-search-result-meta text-xs font-medium text-foreground-muted mb-2 px-1">
                  {statusText}
                </p>
                {/* Normal list flow within the scroll container (issue #1657):
                    the page is bounded at 50 hits, so absolute-position
                    virtualization — which overlapped wrapped excerpts and
                    removed offscreen focus targets — is gone. */}
                <ul ref={listRef} className="list-none p-0 m-0 space-y-2">
                  {results.map((result, i) => (
                    <li key={result.cfi}>
                      <button
                        type="button"
                        data-search-result
                        onClick={() => {
                          onNavigate(result.cfi);
                        }}
                        className="w-full text-left p-3 rounded-lg hover:bg-background-secondary transition-colors border border-transparent hover:border-border group focus-visible:ring-2 focus-visible:ring-accent outline-none"
                        aria-label={t('reader.searchResultLabel', {
                          index: pageOffset + i + 1,
                          chapter: result.chapterTitle ?? t('reader.untitledBook'),
                        })}
                      >
                        {result.chapterTitle && (
                          <span className="block text-[10px] uppercase tracking-wider font-bold text-accent mb-1 break-words">
                            {result.chapterTitle}
                          </span>
                        )}
                        <p className="text-sm text-foreground leading-relaxed line-clamp-3 break-words">
                          {renderSnippet(result.excerpt, query, result.cfi)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
                {hasMore && (
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={isSearching}
                    className="mt-3 w-full rounded-lg border border-border bg-background-secondary px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-background disabled:opacity-50"
                  >
                    {t('reader.searchLoadMore')}
                  </button>
                )}
              </>
            ) : (
              // An error (e.g. an empty spine's "unavailable" state) replaces
              // the zero-hit message — never render both at once (issue #1656).
              !isSearching &&
              !error && (
                <div className="flex flex-col items-center justify-center py-12 text-foreground-muted">
                  <svg
                    className="w-12 h-12 mb-3 opacity-20"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                    />
                  </svg>
                  <p className="text-sm">{t('reader.searchNoResults')}</p>
                </div>
              )
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}
