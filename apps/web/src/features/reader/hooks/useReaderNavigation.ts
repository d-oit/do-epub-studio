import { useCallback, useRef, type RefObject } from 'react';
import type { Rendition } from '@intity/epub-js';

export type NavigateToAnnotation = (chapterRef: string, cfiRange?: string) => Promise<void>;

interface BookmarkLocator {
  locator: { cfi?: string | null };
}

/**
 * Stable ref ownership for the annotation pipeline flowing into useReaderEpub
 * (issue #1653), isolated from ReaderPage to restore headroom under the
 * 500-line cap: the navigation callback ref — created before useReaderEpub
 * runs, because useReaderEpub needs it while the rendition ref only exists
 * after it (temporal dead zone) — plus the highlights/comments refs that
 * always read the latest store state.
 */
export function useReaderEpubAnnotationRefs<H, C>(highlights: H, comments: C) {
  // Ref to the navigation callback so it can be passed to useReaderEpub
  // (declared below in the caller) without a temporal-dead-zone error. The
  // callback is updated on every render to read the latest renditionRef.
  const navigateRef = useRef<NavigateToAnnotation>(async () => {});
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  return { navigateRef, highlightsRef, commentsRef };
}

/**
 * Rendition navigation callbacks (issue #1653), isolated from ReaderPage:
 * annotation jumps, TOC chapters (which also close the active panel so focus
 * returns to the toolbar), in-book search hits and bookmarks. The rendition
 * ref is a stable useRef object, so callback identities are stable; panel
 * state stays with the caller via the injected setter.
 */
export function useReaderNavigation(
  renditionRef: RefObject<Rendition | null>,
  navigateRef: RefObject<NavigateToAnnotation>,
  setActivePanel: (panel: null) => void,
) {
  // Navigate to an annotation by displaying the given chapter/CFI on the
  // rendition. renditionRef is a stable useRef object, so its identity never
  // changes and including it in the deps array is safe.
  const handleNavigateToAnnotation = useCallback<NavigateToAnnotation>(
    async (chapterRef, cfiRange) => {
      if (!renditionRef.current) return;
      await renditionRef.current.display(cfiRange ?? chapterRef);
    },
    [renditionRef],
  );
  navigateRef.current = handleNavigateToAnnotation;

  const navigateToChapter = useCallback(
    async (href: string) => {
      if (renditionRef.current) {
        await renditionRef.current.display(href);
        setActivePanel(null);
      }
    },
    [renditionRef, setActivePanel],
  );

  const navigateToCfi = useCallback(
    (cfi: string) => {
      if (renditionRef.current) void renditionRef.current.display(cfi);
    },
    [renditionRef],
  );

  const navigateToBookmark = useCallback(
    (bookmark: BookmarkLocator) => {
      if (bookmark.locator.cfi && renditionRef.current) {
        void renditionRef.current.display(bookmark.locator.cfi);
      }
    },
    [renditionRef],
  );

  return { handleNavigateToAnnotation, navigateToChapter, navigateToCfi, navigateToBookmark };
}
