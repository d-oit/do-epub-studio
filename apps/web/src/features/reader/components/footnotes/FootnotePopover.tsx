import { useEffect, useRef } from 'react';
import { useKeyboardShortcut } from '../../../../hooks/useKeyboardShortcut';
import { useFocusTrap } from '@do-epub-studio/ui';

const supportsPopover = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;

interface FootnotePopoverProps {
  /** Sanitized fragment + fixed anchor computed by `useFootnotePopover`. */
  popover: {
    kind: 'footnote' | 'glossary';
    title: string | null;
    attribution: string | null;
    html: string;
    text: string;
    top: number;
    left: number;
  };
  heading: string;
  closeLabel: string;
  onClose: () => void;
}

/**
 * Transient in-reader popover for footnote content and glossary terms.
 * Dual-path like the annotation toolbar: native `popover="auto"` (top layer,
 * browser-managed light dismiss) with a JS fallback (focus trap + click
 * outside) for browsers without the Popover API. Content HTML is already
 * sanitized by the reader-core fragment policy; link clicks are intercepted
 * so a surviving href can never navigate the app shell.
 */
export function FootnotePopover({ popover, heading, closeLabel, onClose }: FootnotePopoverProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const useNativePopover = useRef(supportsPopover).current;

  // Native path: open on mount; the browser fires `toggle` with newState
  // 'closed' for light dismiss and Escape — translate that to onClose.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !useNativePopover) return;
    const handleToggle = (event: Event): void => {
      if ((event as ToggleEvent).newState === 'closed') onClose();
    };
    el.addEventListener('toggle', handleToggle);
    try {
      el.showPopover();
    } catch {
      // Popover API present but show failed (e.g. detached): fallback CSS
      // keeps the panel visible since data-fallback is only set when the
      // API is absent; force the fallback path here.
      el.removeAttribute('popover');
    }
    return () => {
      el.removeEventListener('toggle', handleToggle);
      if (el.matches(':popover-open')) el.hidePopover();
    };
  }, [useNativePopover, onClose]);

  // Fallback path only: focus trap, Escape, click outside. On the native
  // path the browser manages focus and dismiss.
  useFocusTrap(!useNativePopover, containerRef);

  useKeyboardShortcut('Escape', () => {
    if (!useNativePopover) onClose();
  });

  useEffect(() => {
    if (useNativePopover) return;
    const handleMouseDown = (event: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [useNativePopover, onClose]);

  // Restore focus to the reading surface when the popover goes away.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (!useNativePopover) containerRef.current?.focus();
    return () => {
      previous?.focus?.();
    };
  }, [useNativePopover]);

  const handleContentClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as Element | null;
    const link = target?.closest?.('a[href]');
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('https://') || href.startsWith('http://')) {
      window.open(href, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      ref={containerRef}
      data-container-name="footnote-popover"
      role="dialog"
      aria-label={popover.title ?? heading}
      tabIndex={-1}
      popover={useNativePopover ? 'auto' : undefined}
      data-fallback={useNativePopover ? undefined : 'js'}
      data-popover-closed={useNativePopover ? undefined : 'false'}
      className="fixed z-50 glass-panel rounded-xl shadow-glass-lg border border-border p-4 text-sm text-foreground animate-scale-in"
      style={{
        top: popover.top,
        left: popover.left,
        width: 'min(360px, calc(100vw - 24px))',
        maxHeight: 'min(50vh, 400px)',
        overflowY: 'auto',
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {popover.title ?? heading}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          className="rounded-md p-1 text-muted-foreground hover:bg-background-secondary hover:text-foreground"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
              clipRule="evenodd"
            />
          </svg>
        </button>
      </div>
      <div onClick={handleContentClick} dangerouslySetInnerHTML={{ __html: popover.html }} />
      {popover.attribution && (
        <p className="mt-2 text-xs text-muted-foreground">— {popover.attribution}</p>
      )}
      <span className="sr-only" aria-live="polite">
        {popover.text}
      </span>
    </div>
  );
}
