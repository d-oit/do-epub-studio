import { useCallback, useEffect, useRef, useState } from 'react';
import type { Book, Contents, Rendition } from '@intity/epub-js';
import {
  extractFootnoteFromDocument,
  extractFootnoteFromRawChapterHtml,
  footnoteHrefTarget,
  isNoterefAnchor,
  sanitizeFootnoteContent,
} from '@do-epub-studio/reader-core';
import {
  fetchGlossaryTerms,
  matchGlossaryTerm,
  type GlossaryTerm,
} from '../../../lib/offline/glossary';
import { logClientEvent } from '../../../lib/client-logger';
import { createTraceId, createSpanId } from '@do-epub-studio/shared';

const MAX_SELECTION_TEXT = 120;
const POPOVER_WIDTH = 360;
const POPOVER_MARGIN = 12;

export interface FootnotePopoverState {
  kind: 'footnote' | 'glossary';
  /** Glossary term title; null for footnotes (generic i18n heading). */
  title: string | null;
  attribution: string | null;
  /** Sanitized fragment HTML (reader-core fragment policy). */
  html: string;
  /** Bounded plain text for accessibility announcements. */
  text: string;
  /** Fixed-position anchor in the reader document's viewport. */
  top: number;
  left: number;
}

/** Frame-viewport rect → reader-document viewport coords (fixed popover). */
function toViewportRect(
  frameRect: { left: number; top: number },
  iframe: HTMLIFrameElement,
): { top: number; left: number } {
  const iframeRect = iframe.getBoundingClientRect();
  const left = Math.max(
    POPOVER_MARGIN,
    Math.min(iframeRect.left + frameRect.left, window.innerWidth - POPOVER_WIDTH - POPOVER_MARGIN),
  );
  return { top: Math.max(POPOVER_MARGIN, iframeRect.top + frameRect.top), left };
}

/**
 * Resolves a footnote href's path portion against the current chapter href.
 * `URL` does the relative-path math (`../`, same-dir) against a synthetic
 * base; percent-decoding failures fall back to the raw path.
 */
function resolveChapterPath(hrefPath: string, currentChapterHref: string | null): string {
  try {
    const resolved = new URL(hrefPath, `https://epub.invalid/${currentChapterHref ?? ''}`);
    return decodeURIComponent(resolved.pathname.slice(1));
  } catch {
    return hrefPath;
  }
}

interface UseFootnotePopoverOptions {
  rendition: Rendition | null;
  book: Book | null;
  bookId: string | null;
}

export function useFootnotePopover({ rendition, book, bookId }: UseFootnotePopoverOptions): {
  popover: FootnotePopoverState | null;
  close: () => void;
} {
  const [popover, setPopover] = useState<FootnotePopoverState | null>(null);
  const termsRef = useRef<GlossaryTerm[]>([]);

  useEffect(() => {
    let active = true;
    termsRef.current = [];
    if (!bookId) {
      return () => {
        active = false;
      };
    }
    void fetchGlossaryTerms(bookId)
      .then((terms) => {
        if (active) termsRef.current = terms;
      })
      .catch(() => {
        // Offline without a cache: glossary lookup stays unavailable.
      });
    return () => {
      active = false;
    };
  }, [bookId]);

  /**
   * Opens the popover from an already-extracted, sanitized fragment.
   * Returns false when the anchor cannot be positioned (caller falls back).
   */
  const openPopover = useCallback(
    (
      kind: FootnotePopoverState['kind'],
      content: { html: string; text: string },
      frameRect: { left: number; top: number } | null,
      iframe: HTMLIFrameElement | null,
      title: string | null,
      attribution: string | null,
    ): boolean => {
      if (!iframe || !frameRect) return false;
      const { top, left } = toViewportRect(frameRect, iframe);
      logClientEvent({
        level: 'info',
        traceId: createTraceId(),
        spanId: createSpanId(),
        event: 'reader.footnote_popover_open',
        metadata: { kind, textLength: content.text.length },
      });
      setPopover({ kind, title, attribution, html: content.html, text: content.text, top, left });
      return true;
    },
    [],
  );

  useEffect(() => {
    if (!rendition) return;
    // epub.js Rendition.destroy() sets `hooks` to undefined. A rendition
    // switch destroys the old rendition while this effect still references
    // it — both in the cleanup below and when a re-run starts before the new
    // rendition exists — so bail out rather than touch a torn-down object.
    // destroy() has already cleared every registered hook, so there is
    // nothing to register or deregister; the next run with a live rendition
    // registers again.
    if (!rendition.hooks) return;

    const footnoteHook = (contents: Contents): void => {
      const document_ = contents.document;
      if (!document_) return;
      const contentsIframe =
        contents.window?.frameElement instanceof HTMLIFrameElement
          ? contents.window.frameElement
          : null;

      const handleClick = (event: MouseEvent): void => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        const targetEl = event.target as Element | null;
        if (!targetEl || typeof targetEl.closest !== 'function') return;
        const link = targetEl.closest('a[href]');
        if (!link || link.hasAttribute('download')) return;
        const targetWindow = link.getAttribute('target');
        if (targetWindow && targetWindow !== '_self') return;

        const href = link.getAttribute('href');
        if (!href) return;
        const target = footnoteHrefTarget(href);
        if (!target) return;
        const noteref = isNoterefAnchor(link);

        // Same-document footnote: resolve and sanitize synchronously, so
        // preventDefault lands inside the event dispatch (before the
        // browser's default fragment navigation).
        if (target.chapterHref === null) {
          const content = extractFootnoteFromDocument(document_, href, link);
          if (!content) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          const frameRect = link.getBoundingClientRect();
          openPopover('footnote', content, frameRect, contentsIframe, null, null);
          return;
        }

        // Cross-chapter: the target cannot be inspected without an async
        // archive read, so hijack only role-marked noterefs (bounded
        // decision); unmarked links keep default navigation.
        if (!noteref) return;
        event.preventDefault();
        event.stopImmediatePropagation();

        const currentHref = rendition.location?.start?.href ?? null;
        const chapterHref = resolveChapterPath(target.chapterHref, currentHref);
        void book?.archive
          ?.getText(chapterHref)
          .then((raw) => (raw ? extractFootnoteFromRawChapterHtml(raw, href) : null))
          .then((content) => {
            if (content) {
              openPopover(
                'footnote',
                content,
                link.getBoundingClientRect(),
                contentsIframe,
                null,
                null,
              );
              return;
            }
            // Extraction failed (missing target, unmarked aside): preserve
            // the default navigation behavior instead of swallowing it.
            return rendition.display(href).catch(() => {
              logClientEvent({
                level: 'warn',
                traceId: createTraceId(),
                spanId: createSpanId(),
                event: 'reader.footnote_popover_fallback_nav_failed',
                metadata: { hrefLength: href.length },
              });
            });
          })
          .catch(() => {
            // Archive read failed: the click is already consumed, so preserve
            // the default navigation behavior here too.
            logClientEvent({
              level: 'warn',
              traceId: createTraceId(),
              spanId: createSpanId(),
              event: 'reader.footnote_popover_extract_failed',
              metadata: { hrefLength: href.length },
            });
            return rendition.display(href).catch(() => {
              logClientEvent({
                level: 'warn',
                traceId: createTraceId(),
                spanId: createSpanId(),
                event: 'reader.footnote_popover_fallback_nav_failed',
                metadata: { hrefLength: href.length },
              });
            });
          });
      };

      document_.addEventListener('click', handleClick, true);
    };

    const glossaryHook = (contents: Contents): void => {
      const document_ = contents.document;
      if (!document_) return;
      const contentsIframe =
        contents.window?.frameElement instanceof HTMLIFrameElement
          ? contents.window.frameElement
          : null;

      const handleMouseUp = (): void => {
        const selection = contents.window?.getSelection();
        const text = selection?.toString() ?? '';
        if (!text || text.length > MAX_SELECTION_TEXT) return;
        const term = matchGlossaryTerm(termsRef.current, text);
        if (!term) return;
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!range) return;
        // Glossary content is creator-authored API data, never trusted raw:
        // it goes through the same fragment sanitizer as footnote HTML.
        const content = sanitizeFootnoteContent(term.content);
        if (!content) return;
        openPopover(
          'glossary',
          content,
          range.getBoundingClientRect(),
          contentsIframe,
          term.title,
          term.attribution,
        );
      };

      document_.addEventListener('mouseup', handleMouseUp, true);
    };

    rendition.hooks.content.register(footnoteHook);
    rendition.hooks.content.register(glossaryHook);

    const handleRelocated = (): void => {
      setPopover(null);
    };
    rendition.on('relocated', handleRelocated);

    return () => {
      // Same destroyed-rendition guard as above: after destroy() the hooks
      // are already cleared, so deregistration is unnecessary and would
      // throw on `hooks` being undefined.
      if (rendition.hooks) {
        rendition.hooks.content.deregister(footnoteHook);
        rendition.hooks.content.deregister(glossaryHook);
        rendition.off('relocated', handleRelocated);
      }
    };
  }, [rendition, book, openPopover]);

  const close = useCallback((): void => {
    setPopover(null);
  }, []);

  // Escape must close the popover while focus is inside the sandboxed frame:
  // keydown events there never reach the parent window, and the native
  // popover light dismiss only fires when focus is inside the popover itself.
  const closeRef = useRef<() => void>(close);
  closeRef.current = close;

  useEffect(() => {
    if (!rendition) return;
    // Destroyed-rendition guard, same reasoning as the footnote effect above.
    if (!rendition.hooks) return;

    const escapeHook = (contents: Contents): void => {
      const document_ = contents.document;
      if (!document_) return;

      const handleKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') closeRef.current();
      };

      document_.addEventListener('keydown', handleKeyDown, true);
    };

    rendition.hooks.content.register(escapeHook);
    return () => {
      if (rendition.hooks) rendition.hooks.content.deregister(escapeHook);
    };
  }, [rendition]);

  return { popover, close };
}
