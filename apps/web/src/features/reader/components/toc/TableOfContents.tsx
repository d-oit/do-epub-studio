import { useRef, useEffect, useCallback, useState, useMemo, Fragment } from 'react';
import { useFocusTrap } from '@do-epub-studio/ui';
import { IconButton } from '../../../../components/ui';
import { VirtualList } from '../../../../components/VirtualList';
import type { TranslationKeys } from '../../../../i18n';
import { useKeyboardShortcut } from '../../../../hooks/useKeyboardShortcut';

interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

interface LandmarkItem {
  type?: string;
  label: string;
  href: string;
}

interface TableOfContentsProps {
  isOpen: boolean;
  toc: TocItem[];
  landmarks?: LandmarkItem[];
  currentChapter: string | null;
  onClose: () => void;
  onNavigate: (href: string) => void;
  t: (key: TranslationKeys) => string;
  direction?: 'ltr' | 'rtl';
}

interface FlatTocItem {
  item: TocItem;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
}

// Render all items eagerly when count is at or below this; virtualize above it.
// Threshold derived from a measured TBT of < 200ms for the reader on 200 chapters
// (per plan 065 acceptance criteria).
const VIRTUALIZE_THRESHOLD = 50;
const TOC_ITEM_HEIGHT = 44; // px-3 py-2 text-sm rounded + touch-target

function collectAncestorHrefs(items: TocItem[], targetHref: string | null): Set<string> {
  const ancestors = new Set<string>();
  if (!targetHref) return ancestors;

  function search(nodes: TocItem[], path: string[]): boolean {
    for (const node of nodes) {
      if (node.href === targetHref) {
        for (const href of path) ancestors.add(href);
        return true;
      }
      if (node.subitems && node.subitems.length > 0) {
        if (search(node.subitems, [...path, node.href])) return true;
      }
    }
    return false;
  }

  search(items, []);
  return ancestors;
}

function flattenVisibleToc(items: TocItem[], expanded: Set<string>, depth = 0): FlatTocItem[] {
  const result: FlatTocItem[] = [];
  for (const item of items) {
    const hasChildren = !!(item.subitems && item.subitems.length > 0);
    const isExpanded = expanded.has(item.href);
    result.push({ item, depth, hasChildren, isExpanded });
    if (hasChildren && isExpanded && item.subitems) {
      result.push(...flattenVisibleToc(item.subitems, expanded, depth + 1));
    }
  }
  return result;
}

function countAllItems(items: TocItem[]): number {
  let count = 0;
  for (const item of items) {
    count += 1;
    if (item.subitems) count += countAllItems(item.subitems);
  }
  return count;
}

export function TableOfContents({
  isOpen,
  toc,
  landmarks = [],
  currentChapter,
  onClose,
  onNavigate,
  t,
  direction,
}: TableOfContentsProps) {
  const panelRef = useRef<HTMLElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(isOpen, panelRef);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const totalItemCount = useMemo(() => countAllItems(toc), [toc]);
  const shouldVirtualize = totalItemCount > VIRTUALIZE_THRESHOLD;

  // Auto-expand ancestors of the current chapter when it changes.
  useEffect(() => {
    if (!currentChapter) return;
    setExpanded((prev) => {
      const ancestors = collectAncestorHrefs(toc, currentChapter);
      const next = new Set(prev);
      for (const href of ancestors) next.add(href);
      return next;
    });
  }, [currentChapter, toc]);

  const flatItems = useMemo(() => flattenVisibleToc(toc, expanded), [toc, expanded]);
  const activeIndex = flatItems.findIndex((f) => currentChapter === f.item.href);

  useKeyboardShortcut('Escape', onClose, { enabled: isOpen });

  const toggleExpanded = useCallback((href: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(href)) {
        next.delete(href);
      } else {
        next.add(href);
      }
      return next;
    });
  }, []);

  // Scroll the active chapter into view after the list mounts. For virtualized
  // lists we pass scrollToIndex to VirtualList so it can position the active
  // item even when it's outside the initial visible window. For short lists
  // the ref attaches directly. activeIndex is a dep (and guard) so the effect
  // re-runs when auto-expanding ancestors mounts a nested active item after
  // the first pass — mirroring VirtualList's [scrollToIndex, itemHeight] deps.
  useEffect(() => {
    if (isOpen && !shouldVirtualize && activeIndex >= 0 && activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isOpen, shouldVirtualize, activeIndex]);

  const onVisibleRangeChange = useCallback((start: number, end: number) => {
    void start;
    void end;
  }, []);

  const renderTocItem = useCallback(
    (flat: FlatTocItem, index: number) => {
      const { item, depth, hasChildren, isExpanded } = flat;
      const isActive = currentChapter === item.href;
      const isRtlLocal = direction === 'rtl';
      const indentStyle = {
        paddingInlineStart: `${0.75 + depth * 1}rem`,
      };
      return (
        <div
          className={`flex items-center min-h-[44px] rounded transition-colors duration-150 ${
            isActive
              ? 'bg-background-secondary text-foreground font-medium shadow-sm'
              : 'text-foreground hover:bg-background-secondary'
          }`}
          style={indentStyle}
          data-toc-index={index}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleExpanded(item.href)}
              aria-expanded={isExpanded}
              aria-label={isExpanded ? t('reader.toc.collapse') : t('reader.toc.expand')}
              className="min-h-11 min-w-11 flex items-center justify-center text-foreground-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent outline-none rounded shrink-0"
            >
              <svg
                className={`w-4 h-4 transition-transform duration-150 ${isExpanded ? 'rotate-90' : ''} ${isRtlLocal ? 'rtl:rotate-180' : ''}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </button>
          ) : (
            <span className="w-11 shrink-0" aria-hidden="true" />
          )}
          <button
            ref={isActive ? activeItemRef : undefined}
            onClick={() => {
              onNavigate(item.href);
            }}
            aria-current={isActive ? 'location' : undefined}
            className={`flex-1 px-3 py-2 text-sm rounded transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent outline-none flex items-center min-h-[44px] ${
              isRtlLocal ? 'text-right justify-end' : 'text-left justify-start'
            }`}
          >
            {item.label}
          </button>
        </div>
      );
    },
    [currentChapter, direction, onNavigate, t, toggleExpanded],
  );

  if (!isOpen) return null;

  const isRtl = direction === 'rtl';

  // F2 layering: z-50 matches the reader toolbar (packages/ui/src/header.tsx);
  // at equal z-50 DOM order decides, and ReaderPage mounts every panel after
  // <ReaderToolbar>, so this panel paints over the toolbar and its title row
  // and close button stay visible and clickable. Keep in sync with the other
  // full-height side panels (Comments/Info/Bookmarks/Search/Export).
  return (
    <aside
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="toc-title"
      dir={direction}
      data-container-name="toc-panel"
      className={`cq cq--toc-panel fixed inset-y-0 w-64 bg-background border-border z-50 flex flex-col ${
        isRtl ? 'right-0 border-l' : 'left-0 border-r'
      }`}
    >
      <div className="p-4 border-b border-border flex justify-between items-center">
        <h2 id="toc-title" className="font-semibold">
          {t('reader.tableOfContents')}
        </h2>
        <IconButton onClick={onClose} variant="ghost" aria-label={t('a11y.close')}>
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </IconButton>
      </div>
      <div className="flex-1 p-2 overflow-y-auto">
        {toc.length > 0 ? (
          shouldVirtualize ? (
            <VirtualList
              items={flatItems}
              itemHeight={TOC_ITEM_HEIGHT}
              className="h-full"
              ariaLabel={t('reader.tableOfContents')}
              renderItem={renderTocItem}
              onVisibleRangeChange={onVisibleRangeChange}
              scrollToIndex={activeIndex >= 0 ? activeIndex : undefined}
            />
          ) : (
            <nav data-testid="toc-list">
              {flatItems.map((flat, index) => (
                <Fragment key={`${flat.item.href}-${index}`}>{renderTocItem(flat, index)}</Fragment>
              ))}
            </nav>
          )
        ) : (
          <p className="px-3 py-2 text-sm text-foreground-muted">{t('reader.noChapters')}</p>
        )}
        {landmarks.length > 0 && (
          <nav
            className="mt-4 pt-3 border-t border-border"
            aria-label={t('reader.toc.landmarks')}
            data-testid="toc-landmarks"
          >
            <h3 className="px-3 pb-2 text-xs font-semibold text-foreground-muted uppercase">
              {t('reader.toc.landmarks')}
            </h3>
            {landmarks.map((landmark, index) => {
              const isActive = currentChapter === landmark.href;
              return (
                <button
                  key={`${landmark.href}-${index}`}
                  type="button"
                  onClick={() => onNavigate(landmark.href)}
                  aria-current={isActive ? 'location' : undefined}
                  className={`w-full px-3 py-2 text-sm rounded transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent outline-none flex items-center min-h-[44px] ${
                    direction === 'rtl' ? 'text-right justify-end' : 'text-left justify-start'
                  } ${
                    isActive
                      ? 'bg-background-secondary text-foreground font-medium shadow-sm'
                      : 'text-foreground hover:bg-background-secondary'
                  }`}
                >
                  {landmark.label}
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </aside>
  );
}
