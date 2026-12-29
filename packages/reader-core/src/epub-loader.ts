import type { Book, Rendition, Location, Contents } from '@intity/epub-js';
import type {
  TocItem,
  SpineItem,
  BookMetadata,
  ProgressPosition,
  MediaOverlayManifest,
  RenditionItem,
} from './epub-types';
import { createTraceId, createSpanId, serializeError, withTimeout } from '@do-epub-studio/shared';
import { parseLoadedEpubMetadata } from './epub-loader-metadata';
import { acquireParserLease, type ParserWorkerLease } from './epub-parser-worker';
import {
  createEpubSanitizerHook,
  createExternalUrlGuardHook,
  type ExternalUrlPolicy,
} from './sanitizer';
import { EpubLoadError } from './epub-loader-error';
import { LoaderEventRegistry, type EventCallback } from './epub-loader-events';
import { runLoadPipeline, type LoadPipelineState } from './epub-loader-load';

// Re-export the loader error class so epub-loader.ts keeps its public API
// unchanged (index.ts does `export * from './epub-loader'`).
export { EpubLoadError } from './epub-loader-error';

export interface EpubRenditionHandle {
  display(target?: string): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  resize(width: number, height: number): void;
  on(event: string, callback: EventCallback): void;
  off(event: string, callback: EventCallback): void;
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

export interface EpubLoader {
  load(url: string | Uint8Array, options?: { rootfile?: string }): Promise<void>;
  createRendition(container: HTMLElement): EpubRenditionHandle;
  destroy(): void;
  getMetadata(): BookMetadata;
  getBook(): Book | null;
  getToc(): TocItem[];
  getSpineItems(): SpineItem[];
  getProgress(): ProgressPosition | null;
  setProgress(cfi: string): Promise<void>;
  on(event: string, callback: EventCallback): void;
  off(event: string, callback: EventCallback): void;
  getMediaOverlays(): Promise<MediaOverlayManifest>;
  getRenditions(): Promise<RenditionItem[]>;
  getActiveRendition(): RenditionItem | null;
  rendition: EpubRenditionHandle | null;
}

export interface EpubLoaderLogEntry {
  level: 'error';
  event: string;
  traceId: string;
  spanId: string;
  error: ReturnType<typeof serializeError>;
}

interface EpubLoaderOptions {
  onEvent?: (event: string, data: unknown) => void;
  onLog?: (entry: EpubLoaderLogEntry) => void;
  flow?: 'paginated' | 'scrolled' | 'scrolled-doc';
  manager?: 'default' | 'continuous';
  /** Total timeout for the entire load pipeline (default: 30s) */
  loadTimeoutMs?: number;
  /**
   * External (absolute `http(s)`) URL policy for EPUB content. Defaults to
   * `block-all`; set `mode: 'allowlist'` with `hosts` in a deployment that
   * needs to permit specific trusted hosts (see `ExternalUrlPolicy`).
   */
  externalUrlPolicy?: ExternalUrlPolicy;
  rootfile?: string;
}

export function createEpubLoader(options?: EpubLoaderOptions): EpubLoader {
  // Mutable state resolved by the load pipeline (`epub-loader-load`); the
  // loader's getters and the parsed-metadata cache read from it.
  const state: LoadPipelineState = {
    book: null,
    renditions: [],
    activeRendition: null,
    rawNav: null,
    rawMeta: null,
    rawSpine: null,
  };
  let parserLease: ParserWorkerLease | null = null;
  const getParserLease = (): ParserWorkerLease => {
    parserLease ??= acquireParserLease();
    return parserLease;
  };
  const events = new LoaderEventRegistry(options?.onEvent);
  let rendition: Rendition | null = null;
  let renditionHandle: EpubRenditionHandle | null = null;
  let toc: TocItem[] = [];
  let spineItems: SpineItem[] = [];
  let metadata: BookMetadata = { title: '' };
  let currentProgress: ProgressPosition | null = null;
  let mediaOverlayManifest: MediaOverlayManifest | null = null;
  let destroyed = false;
  let previousPageHideHandler: Window['onpagehide'] = null;
  let renditionPageHideHandler: Window['onpagehide'] = null;
  let pageHideCaptureComplete = false;
  let parsed = false;

  const perf =
    typeof globalThis !== 'undefined' && typeof globalThis.performance !== 'undefined'
      ? globalThis.performance
      : undefined;

  function ensureParsed(): void {
    if (parsed || !state.book) return;
    parsed = true;
    const loaded = parseLoadedEpubMetadata({
      book: state.book,
      rawNav: state.rawNav,
      rawMeta: state.rawMeta,
      rawSpine: state.rawSpine,
    });
    if (loaded.toc) toc = loaded.toc;
    if (loaded.spineItems) spineItems = loaded.spineItems;
    if (loaded.metadata) metadata = loaded.metadata;
  }

  async function load(
    url: string | Uint8Array,
    loadOptions?: { rootfile?: string },
  ): Promise<void> {
    if (destroyed) {
      throw new Error('EpubLoader has been destroyed');
    }

    const traceId = createTraceId();
    const spanId = createSpanId();
    const totalTimeout = options?.loadTimeoutMs ?? 30_000;

    try {
      await withTimeout((signal) => loadInner(url, signal, loadOptions), {
        timeoutMs: totalTimeout,
        operation: 'epub-load',
        traceId,
      });
    } catch (error) {
      const formatted = serializeError(error);
      options?.onLog?.({
        level: 'error',
        event: 'epub-loader.error',
        traceId,
        spanId,
        error: formatted,
      });
      const wrapped = new Error(`Failed to load EPUB: ${formatted.message}`, {
        cause: error,
      });
      if (error instanceof EpubLoadError && error.code) {
        Object.assign(wrapped, { code: error.code });
      }
      throw wrapped;
    }
  }

  async function loadInner(
    url: string | Uint8Array,
    signal?: AbortSignal,
    loadOptions?: { rootfile?: string },
  ): Promise<void> {
    await runLoadPipeline(
      url,
      state,
      {
        perf,
        rootfile: options?.rootfile,
        isDestroyed: () => destroyed,
        parseEpub: (source) =>
          destroyed
            ? Promise.reject(new Error('Loader has been destroyed'))
            : getParserLease().parse(source),
      },
      signal,
      loadOptions,
    );
  }

  function createRenditionHandle(container: HTMLElement): EpubRenditionHandle {
    if (!state.book) {
      throw new Error('Book not loaded. Call load() first.');
    }
    if (rendition) {
      // renditionHandle is guaranteed set here since rendition exists
      return renditionHandle as EpubRenditionHandle;
    }

    rendition = state.book.renderTo(container, {
      width: '100%',
      height: '100%',
      spread: 'auto',
      sandbox: ['allow-same-origin'],
      flow: options?.flow,
      manager: options?.manager ?? 'default',
    });

    // Security: ADR-035 Mandatory sanitization + external-URL hardening.
    // Layer 1 strips disallowed external http(s) hrefs at content-ingestion;
    // Layer 2 (CSP) is the fetch-level egress guard backstop.
    rendition.hooks.content.register(
      createEpubSanitizerHook({ externalUrlPolicy: options?.externalUrlPolicy }).hook,
    );
    rendition.hooks.content.register(createExternalUrlGuardHook(options?.externalUrlPolicy).hook);

    // Bridge rendition events to the loader's event system
    rendition.on('relocated', (location: Location) => {
      const progress: ProgressPosition = {
        cfi: location.start.cfi,
        percentage: location.start.percentage,
        displayed: {
          index: location.start.displayed?.page ?? 0,
          href: location.start.href,
        },
      };
      currentProgress = progress;
      events.emit('relocated', progress);
    });

    rendition.on('displayed', () => {
      events.emit('displayed', null);
    });

    rendition.on('attached', (data: unknown) => {
      events.emit('attached', data);
    });

    rendition.on('started', () => {
      events.emit('started', null);
    });

    renditionHandle = {
      async display(target?: string): Promise<void> {
        if (!rendition) {
          throw new Error('Rendition not initialized');
        }
        const pageHideBeforeDisplay = typeof window === 'undefined' ? null : window.onpagehide;
        try {
          await rendition.display(target);
        } finally {
          if (!pageHideCaptureComplete && typeof window !== 'undefined') {
            const pageHideHandler = window.onpagehide;
            if (pageHideHandler && pageHideHandler !== pageHideBeforeDisplay) {
              previousPageHideHandler = pageHideBeforeDisplay;
              renditionPageHideHandler = pageHideHandler;
              pageHideCaptureComplete = true;
            }
          }
        }
      },
      async prev(): Promise<void> {
        if (!rendition) {
          throw new Error('Rendition not initialized');
        }
        await rendition.prev();
      },
      async next(): Promise<void> {
        if (!rendition) {
          throw new Error('Rendition not initialized');
        }
        await rendition.next();
      },
      resize(width: number, height: number): void {
        if (!rendition) {
          throw new Error('Rendition not initialized');
        }
        // The default manager reuses existing views without reframing them.
        // Clear them so the resize redisplays the current CFI at the new size.
        rendition.clear();
        rendition.resize(width, height);
      },
      on(event: string, callback: EventCallback): void {
        if (!rendition) return;
        rendition.on(event, callback);
      },
      off(event: string, callback: EventCallback): void {
        if (!rendition) return;
        rendition.off(event, callback);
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
        if (!rendition) {
          throw new Error('Rendition not initialized');
        }
        return rendition.themes;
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

    return renditionHandle;
  }

  return {
    load,
    createRendition: createRenditionHandle,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      // EPUB.js stores the manager destroy method on window.onpagehide but
      // never removes it. Restore our previous handler before book cleanup.
      if (
        renditionPageHideHandler &&
        typeof window !== 'undefined' &&
        window.onpagehide === renditionPageHideHandler
      ) {
        window.onpagehide = previousPageHideHandler;
      }
      renditionPageHideHandler = null;
      previousPageHideHandler = null;
      try {
        state.book?.destroy();
      } catch {
        // Best-effort cleanup; book may already be destroyed
      }
      rendition = null;
      renditionHandle = null;
      state.book = null;
      events.clear();
      // Release this loader's lease on the shared parser worker. The worker
      // is reference-counted: it survives until the last owner releases.
      // Only this loader's pending parse requests are cancelled.
      parserLease?.release();
      parserLease = null;
      mediaOverlayManifest = null;
      state.renditions = [];
      state.activeRendition = null;
    },
    getMetadata(): BookMetadata {
      ensureParsed();
      return { ...metadata };
    },
    getBook(): Book | null {
      return state.book;
    },
    getToc(): TocItem[] {
      ensureParsed();
      return [...toc];
    },
    getSpineItems(): SpineItem[] {
      ensureParsed();
      return [...spineItems];
    },
    getProgress(): ProgressPosition | null {
      return currentProgress ? { ...currentProgress } : null;
    },
    async setProgress(cfi: string): Promise<void> {
      if (!rendition) {
        throw new Error('Rendition not created. Call createRendition() first.');
      }
      await rendition.display(cfi);
    },
    on(event: string, callback: EventCallback): void {
      events.on(event, callback);
    },
    off(event: string, callback: EventCallback): void {
      events.off(event, callback);
    },
    async getMediaOverlays(): Promise<MediaOverlayManifest> {
      if (mediaOverlayManifest) return mediaOverlayManifest;
      if (!state.book) return { sequencesByChapter: {}, totalDuration: 0, hasMediaOverlays: false };
      const { extractMediaOverlays } = await import('./media-overlay');
      mediaOverlayManifest = await extractMediaOverlays(state.book);
      return mediaOverlayManifest;
    },
    getRenditions(): Promise<RenditionItem[]> {
      return Promise.resolve([...state.renditions]);
    },
    getActiveRendition(): RenditionItem | null {
      return state.activeRendition;
    },
    get rendition(): EpubRenditionHandle | null {
      return renditionHandle;
    },
  };
}

export function extractCfi(text: string): string | null {
  if (text.length > 2048) return null;
  const match = text.match(/epubcfi\([^)]{1,1024}\)/);
  return match?.[0] ?? null;
}
