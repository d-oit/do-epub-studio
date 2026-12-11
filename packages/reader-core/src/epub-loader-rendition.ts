import type { Book, Contents, Location, Rendition } from '@intity/epub-js';
import type { ProgressPosition } from './epub-types';
import {
  createEpubSanitizerHook,
  createExternalUrlGuardHook,
  type ExternalUrlPolicy,
} from './sanitizer';

export interface EpubRenditionHandle {
  display(target?: string): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  resize(width: number, height: number): void;
  on(event: string, callback: (data: unknown) => void): void;
  off(event: string, callback: (data: unknown) => void): void;
  getContents(): Contents[];
  registerContentHook(fn: (contents: Contents) => void): void;
  /** Register an epub.js render hook (fires once per rendered spine item). */
  registerRenderHook(fn: (contents: Contents) => void): void;
  /**
   * Theme registry of the underlying epub.js rendition. Exposed as a
   * read-only handle to theme APIs so callers (e.g. the author full-preview)
   * can reuse the reader's theme applier without casting the handle to a raw
   * Rendition. Throws when the rendition is gone (destroyed or never created),
   * matching the existing "Rendition not initialized" behavior.
   */
  readonly themes: Rendition['themes'];
}

export interface RenditionCreateOptions {
  flow?: 'paginated' | 'scrolled' | 'scrolled-doc';
  manager?: 'default' | 'continuous';
  externalUrlPolicy?: ExternalUrlPolicy;
}

export interface RenditionManagerEvents {
  emit(event: string, data: unknown): void;
  relocated(progress: ProgressPosition): void;
}

export interface RenditionManagerLike {
  readonly handle: EpubRenditionHandle | null;
  create(): EpubRenditionHandle;
  setProgress(cfi: string): Promise<void>;
  restorePageHide(): void;
}

const RENDITION_NOT_INITIALIZED = 'Rendition not initialized';

/**
 * Owns one epub.js rendition and its public handle for a single loader.
 * The loader keeps a single manager; creating a rendition twice returns the
 * existing handle. Rendition events are bridged to the loader's event system
 * via `events`, and the window.onpagehide capture performed by epub.js on
 * display is recorded here so `restorePageHide()` can undo it on teardown.
 */
export function createRenditionManager(
  book: Book,
  container: HTMLElement,
  options: RenditionCreateOptions,
  events: RenditionManagerEvents,
): RenditionManagerLike {
  let rendition: Rendition | null = null;
  let handle: EpubRenditionHandle | null = null;
  const pageHide = {
    before: null as Window['onpagehide'],
    after: null as Window['onpagehide'],
    captured: false,
  };

  function active(): Rendition {
    if (!rendition) {
      throw new Error(RENDITION_NOT_INITIALIZED);
    }
    return rendition;
  }

  function capturePageHide(prior: Window['onpagehide']): void {
    if (pageHide.captured || typeof window === 'undefined') return;
    const after = window.onpagehide;
    if (after && after !== prior) {
      pageHide.before = prior;
      pageHide.after = after;
      pageHide.captured = true;
    }
  }

  function create(): EpubRenditionHandle {
    if (rendition) {
      return handle as EpubRenditionHandle;
    }

    rendition = book.renderTo(container, {
      width: '100%',
      height: '100%',
      spread: 'auto',
      sandbox: ['allow-same-origin'],
      flow: options.flow,
      manager: options.manager ?? 'default',
    });

    // Security: ADR-035 Mandatory sanitization + external-URL hardening.
    rendition.hooks.content.register(
      createEpubSanitizerHook({ externalUrlPolicy: options.externalUrlPolicy }).hook,
    );
    rendition.hooks.content.register(createExternalUrlGuardHook(options.externalUrlPolicy).hook);

    rendition.on('relocated', (location: Location) => {
      const progress: ProgressPosition = {
        cfi: location.start.cfi,
        percentage: location.start.percentage,
        displayed: {
          index: location.start.displayed?.page ?? 0,
          href: location.start.href,
        },
      };
      events.relocated(progress);
    });

    for (const event of ['displayed', 'started'] as const) {
      rendition.on(event, () => events.emit(event, null));
    }
    rendition.on('attached', (data: unknown) => events.emit('attached', data));

    handle = {
      async display(target?: string): Promise<void> {
        const r = active();
        const before = typeof window === 'undefined' ? null : window.onpagehide;
        try {
          await r.display(target);
        } finally {
          capturePageHide(before);
        }
      },
      async prev(): Promise<void> {
        await active().prev();
      },
      async next(): Promise<void> {
        await active().next();
      },
      resize(width: number, height: number): void {
        const r = active();
        // The default manager reuses existing views without reframing them.
        // Clear them so the resize redisplays the current CFI at the new size.
        r.clear();
        r.resize(width, height);
      },
      on(event: string, callback: (data: unknown) => void): void {
        if (!rendition) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- epubjs event callbacks have varying signatures
        rendition.on(event, callback as any);
      },
      off(event: string, callback: (data: unknown) => void): void {
        if (!rendition) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- epubjs event callbacks have varying signatures
        rendition.off(event, callback as any);
      },
      getContents(): Contents[] {
        if (!rendition) return [];
        try {
          return rendition.getContents();
        } catch {
          return [];
        }
      },
      get themes(): Rendition['themes'] {
        return active().themes;
      },
      registerContentHook(fn: (contents: Contents) => void): void {
        if (!rendition) return;
        rendition.hooks.content.register(fn);
      },
      registerRenderHook(fn: (contents: Contents) => void): void {
        if (!rendition) return;
        rendition.hooks.render.register(fn);
      },
    };

    return handle;
  }

  return {
    get handle(): EpubRenditionHandle | null {
      return handle;
    },
    create,
    async setProgress(cfi: string): Promise<void> {
      await active().display(cfi);
    },
    restorePageHide(): void {
      if (pageHide.after && typeof window !== 'undefined' && window.onpagehide === pageHide.after) {
        window.onpagehide = pageHide.before;
      }
      pageHide.after = null;
      pageHide.before = null;
      pageHide.captured = false;
    },
  };
}
