import { useCallback } from 'react';
import { useTranslation } from '../../../../hooks/useTranslation';

/**
 * Focusable exit from the sandboxed publication content region (issue #1650).
 *
 * epub.js renders the publication into a `sandbox="allow-same-origin"` iframe
 * that the app cannot script, and `ReaderViewer` is the last focusable subtree
 * in the reader document. Without a control after it, forward Tab traversal at
 * the end of the book content has no app-owned focus target to move to, so the
 * engines diverge: Chromium drops focus onto `document.body`, while Firefox
 * wraps back into the frame and a keyboard user cannot leave in the forward
 * direction. This control gives both engines one deterministic next stop.
 *
 * It stays visually hidden until focused (the same affordance as the app-level
 * "skip to main content" link in `App.tsx`) so it adds a keyboard stop without
 * changing the reading surface.
 */
export function ContentExitControl() {
  const { t } = useTranslation();

  const focusReaderToolbar = useCallback(() => {
    const toolbar = document.querySelector<HTMLElement>('[data-container-name="reader-toolbar"]');
    if (!toolbar) return;
    const firstControl = toolbar.querySelector<HTMLElement>(
      'button:not([disabled]), a[href], select:not([disabled]), input:not([disabled])',
    );
    if (firstControl) {
      firstControl.focus();
      return;
    }
    // The toolbar normally holds focusable controls; if a layout variant
    // renders none, focus the region itself so focus still leaves the frame.
    if (!toolbar.hasAttribute('tabindex')) toolbar.setAttribute('tabindex', '-1');
    toolbar.focus();
  }, []);

  return (
    <button
      type="button"
      onClick={focusReaderToolbar}
      data-testid="reader-content-exit"
      className="sr-only focus:not-sr-only focus:fixed focus:bottom-4 focus:left-4 focus:z-[9999] focus:px-4 focus:py-2 focus:bg-accent focus:text-white focus:font-medium focus:rounded-lg focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-white"
    >
      {t('reader.exitContent')}
    </button>
  );
}
