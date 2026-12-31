import { useEffect, useRef, useState } from 'react';
import type { Book, NavItem } from '@intity/epub-js';
import { createEpubLoader } from '@do-epub-studio/reader-core';
import { createSpanId, createTraceId } from '@do-epub-studio/shared';
import { createPerformanceMark, logClientEvent } from '../../../lib/client-logger';
import { useReaderStore } from '../../../stores';
import type { PageDirection } from '../../../stores';
import type { TFunction as TranslationFunction } from '../../../hooks/useTranslation';
import { PrefetchManager } from '../../../lib/prefetch-manager';
import { collectSpineItems, resolveBookDirection } from './useReaderEpub.helpers';
import { resolveBookPresentation, type BookPresentation } from '../lib/epub-presentation';
import type { BookInfo, TocItem, LandmarkItem } from '../lib/epub-init';

export interface EpubLoader {
  load(url: string): Promise<void>;
  destroy(): void;
  getBook(): Book | null;
}

const MAX_TOC_DEPTH = 10;
const MAX_LANDMARKS = 50;

function mapNavItemToTocItem(item: NavItem, depth: number): TocItem {
  const tocItem: TocItem = { label: item.label, href: item.href };
  if (item.subitems && item.subitems.length > 0 && depth < MAX_TOC_DEPTH) {
    tocItem.subitems = item.subitems.map((sub) => mapNavItemToTocItem(sub, depth + 1));
  }
  return tocItem;
}

function mapLandmarkItem(item: {
  type?: string;
  href?: string;
  label?: string;
}): LandmarkItem | null {
  if (!item.href || !item.label) return null;
  return { type: item.type, label: item.label, href: item.href };
}

export interface LoadedEpub {
  book: Book;
  direction: PageDirection;
  presentation: BookPresentation;
  toc: TocItem[];
}

interface EpubLoaderOptions {
  epubUrl: string | null;
  bookId: string | null;
  t: TranslationFunction;
}

export function useEpubLoader({ epubUrl, bookId, t }: EpubLoaderOptions) {
  const setError = useReaderStore((state) => state.setError);
  const setBookDirection = useReaderStore((state) => state.setBookDirection);
  const setIsFixedLayout = useReaderStore((state) => state.setIsFixedLayout);
  const setRenditions = useReaderStore((state) => state.setRenditions);
  const setActiveRendition = useReaderStore((state) => state.setActiveRendition);
  const [selectedRootfile, setSelectedRootfile] = useState<string | null>(null);
  const bookRef = useRef<Book | null>(null);
  const loaderRef = useRef<EpubLoader | null>(null);
  const directionRef = useRef<PageDirection>('default');
  const fixedLayoutRef = useRef(false);
  const prefetchManagerRef = useRef<PrefetchManager | null>(null);
  const prefetchUrlsRef = useRef<string[]>([]);
  const translationRef = useRef(t);
  translationRef.current = t;
  const [loadedEpub, setLoadedEpub] = useState<LoadedEpub | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [landmarks, setLandmarks] = useState<LandmarkItem[]>([]);
  const [metadata, setMetadata] = useState<BookInfo | null>(null);

  useEffect(() => {
    let active = true;
    setLoadedEpub(null);
    setToc([]);
    setLandmarks([]);
    setMetadata(null);
    bookRef.current = null;
    directionRef.current = 'default';
    fixedLayoutRef.current = false;
    setBookDirection('default');
    setIsFixedLayout(false);

    if (!epubUrl)
      return () => {
        active = false;
      };

    createPerformanceMark('reader:load-start');
    const loader = createEpubLoader({ onLog: (entry) => logClientEvent(entry) });
    loaderRef.current = loader;

    const load = async (): Promise<void> => {
      try {
        if (selectedRootfile) {
          await loader.load(epubUrl, { rootfile: selectedRootfile });
        } else {
          await loader.load(epubUrl);
        }
        const book = loader.getBook();
        if (!book) throw new Error('EPUB load returned no book');
        bookRef.current = book;
        await book.ready;
        if (!active) return;

        const [navigation, rawMetadata] = await Promise.all([
          book.loaded.navigation,
          book.loaded.metadata,
        ]);
        const nextToc = navigation.toc
          ? navigation.toc.map((item: NavItem) => mapNavItemToTocItem(item, 0))
          : [];
        const rawLandmarks: unknown = navigation.landmarks;
        const nextLandmarks = Array.isArray(rawLandmarks)
          ? (rawLandmarks as { type?: string; href?: string; label?: string }[])
              .map((item) => mapLandmarkItem(item))
              .filter((item): item is LandmarkItem => item !== null)
              .slice(0, MAX_LANDMARKS)
          : [];
        const direction = resolveBookDirection(book);
        const presentation = await resolveBookPresentation(book, rawMetadata);
        if (!active) return;
        if (typeof loader.getRenditions === 'function') {
          const availableRenditions = await loader.getRenditions();
          setRenditions?.(availableRenditions);
        }
        if (typeof loader.getActiveRendition === 'function') {
          const currentRendition = loader.getActiveRendition();
          setActiveRendition?.(currentRendition);
        }

        // Re-check after the rendition awaits above: teardown may have run
        // while they were pending — never assign refs after cleanup.
        if (!active) return;

        const spineItems = collectSpineItems(book);
        if (spineItems.length > 0) {
          // Resolve spine item hrefs lazily through the book's own Resources
          // instance, only when prefetch fires for the next chapter. Resolving
          // the whole spine upfront would decompress every chapter into memory
          // and delay the reader ready state; the rendition itself loads each
          // chapter from the archive on demand at render time.
          const manager = new PrefetchManager({
            resolveResource: async (href: string) => {
              try {
                const url = await book.resources.createUrl(href);
                if (!active) {
                  // Teardown ran while resolving — revoke immediately and
                  // report no URL so no prefetch link is created.
                  URL.revokeObjectURL(url);
                  return null;
                }
                // Only the latest prefetch target is referenced by the
                // prefetch link; revoke superseded URLs so chapter blobs do
                // not accumulate in memory over a long reading session.
                for (const staleUrl of prefetchUrlsRef.current) {
                  try {
                    URL.revokeObjectURL(staleUrl);
                  } catch {
                    // Already revoked or invalid — safe to ignore.
                  }
                }
                prefetchUrlsRef.current = [url];
                return url;
              } catch {
                // Unresolvable item — prefetch will skip it (safe no-op).
                return null;
              }
            },
          });
          manager.setSpine(spineItems);
          prefetchManagerRef.current = manager;
        }

        directionRef.current = direction;
        fixedLayoutRef.current = presentation.fixedLayout;
        setBookDirection(direction);
        setIsFixedLayout(presentation.fixedLayout);
        setToc(nextToc);
        setLandmarks(nextLandmarks);
        setMetadata(presentation.bookInfo);
        setLoadedEpub({ book, direction, presentation, toc: nextToc });
      } catch (caught) {
        const error = caught instanceof Error ? caught : new Error(String(caught));
        if (!active) {
          logClientEvent({
            level: 'info',
            event: 'reader.epub_init_aborted',
            traceId: createTraceId(),
            spanId: createSpanId(),
            error: { name: error.name, message: error.message },
            metadata: { bookId },
          });
          return;
        }
        logClientEvent({
          level: 'error',
          event: 'reader.epub_init_failed',
          traceId: createTraceId(),
          spanId: createSpanId(),
          error: { name: error.name, message: error.message, stack: error.stack },
          metadata: { bookId },
        });
        setError(translationRef.current('reader.loadError'));
      }
    };

    void load();
    return () => {
      active = false;
      prefetchManagerRef.current?.destroy();
      prefetchManagerRef.current = null;
      // Revoke any blob URLs created for prefetch resolution. Note:
      // book.resources.revokeUrl() only revokes URLs tracked in the
      // resources map (keyed by href, populated during unpack); createUrl()
      // URLs are never tracked there, so revoke them directly.
      for (const url of prefetchUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Already revoked or invalid — safe to ignore.
        }
      }
      prefetchUrlsRef.current = [];
      loader.destroy();
      if (loaderRef.current === loader) loaderRef.current = null;
      bookRef.current = null;
    };
  }, [
    epubUrl,
    bookId,
    selectedRootfile,
    setBookDirection,
    setError,
    setIsFixedLayout,
    setRenditions,
    setActiveRendition,
  ]);

  return {
    bookRef,
    loaderRef,
    loadedEpub,
    toc,
    landmarks,
    metadata,
    directionRef,
    fixedLayoutRef,
    prefetchManagerRef,
    selectedRootfile,
    switchRendition: setSelectedRootfile,
  };
}
