/**
 * EPUB load pipeline: worker parsing, book opening, and archive metadata
 * capture (container.xml, navigation, spine, metadata).
 *
 * Kept out of `epub-loader.ts` (ADR-278 shrink-only ratchet): this is the
 * parsing concern of the loader. The loader owns the mutable state (`state`)
 * and passes callbacks for the values it must observe (`isDestroyed`, perf
 * marks, rootfile preference) so the pipeline stays side-effect-free on the
 * loader's instance variables.
 */
import ePub from '@intity/epub-js';
import type { Book } from '@intity/epub-js';
import { openBookWithRootfile, resolveRenditions } from './rendition-container';
import type { BookContainerHost } from './rendition-container';
import type { RenditionItem } from './epub-types';
import { EpubLoadError } from './epub-loader-error';
import { markLoaderPhase, measureLoaderPhase } from './epub-loader-performance';
import type { EpubParseResult } from './epub-parser-worker';

/** Loader state the pipeline mutates as it resolves the archive. */
export interface LoadPipelineState {
  book: Book | null;
  renditions: RenditionItem[];
  activeRendition: RenditionItem | null;
  rawNav: { toc?: unknown } | null;
  rawMeta: Map<string, string> | null;
  rawSpine: unknown;
}

export interface LoadPipelineOptions {
  perf: Performance | undefined;
  /** Loader-level rootfile preference (fallback for per-load overrides). */
  rootfile?: string;
  isDestroyed: () => boolean;
  /** Owner-scoped parse function from the loader's parser lease. */
  parseEpub: (source: string | Uint8Array) => Promise<EpubParseResult>;
}

export async function runLoadPipeline(
  url: string | Uint8Array,
  state: LoadPipelineState,
  options: LoadPipelineOptions,
  signal?: AbortSignal,
  loadOptions?: { rootfile?: string },
): Promise<void> {
  markLoaderPhase(options.perf, 'epub-fetch-start');
  const result = await options.parseEpub(url);
  // GOAP-224 A7: destroy() may have run while we were awaiting the worker
  // (e.g. reader unmount). Bail before touching any instance state so a
  // destroyed loader cannot keep mutating `book`/raws after teardown.
  if (options.isDestroyed()) return;
  if (!result.valid || !result.data) {
    throw new EpubLoadError(result.error ?? 'Failed to parse EPUB', result.code);
  }
  markLoaderPhase(options.perf, 'epub-fetch-end');
  measureLoaderPhase(options.perf, 'epub-fetch', 'epub-fetch-start', 'epub-fetch-end');

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  markLoaderPhase(options.perf, 'epub-unzip-start');
  const requestedRootfile = loadOptions?.rootfile ?? options.rootfile;
  if (requestedRootfile) {
    state.book = ePub();
    await openBookWithRootfile(
      state.book as unknown as BookContainerHost,
      result.data,
      requestedRootfile,
    );
  } else {
    state.book = ePub(result.data);
  }
  await state.book.opened;
  if (options.isDestroyed()) return;
  markLoaderPhase(options.perf, 'epub-unzip-end');
  measureLoaderPhase(options.perf, 'epub-unzip', 'epub-unzip-start', 'epub-unzip-end');

  const readArchiveText = async (p: string): Promise<string | null> => {
    const normalized = p.startsWith('/') ? p : `/${p}`;
    const res = await state.book?.archive?.getText(normalized);
    if (res != null) return res;
    return state.book?.archive?.getText(p.replace(/^\//, '')) ?? null;
  };

  try {
    const containerXml = await readArchiveText('META-INF/container.xml');
    if (containerXml) {
      state.renditions = await resolveRenditions(containerXml, { getText: readArchiveText });
    }
  } catch {
    state.renditions = [];
  }

  if (requestedRootfile) {
    state.activeRendition =
      state.renditions.find(
        (r) => r.fullPath === requestedRootfile || r.id === requestedRootfile,
      ) ??
      state.renditions[0] ??
      null;
  } else if (state.renditions.length > 0) {
    state.activeRendition = state.renditions[0] ?? null;
  }

  // Fetch navigation, spine, and metadata in parallel — they are
  // independent and already-resolved by the time `opened` fires.
  // Sequential awaits add 20-60ms each on large EPUBs (per plan 065).
  const loaded = state.book.loaded as typeof state.book.loaded & { sections?: Promise<unknown> };
  const [nav, meta, spine] = await Promise.all([
    loaded.navigation,
    loaded.metadata,
    loaded.spine ?? loaded.sections ?? Promise.resolve(null),
  ]);
  if (options.isDestroyed()) return;

  state.rawNav = nav ?? null;
  state.rawMeta = meta ?? state.book.packaging?.metadata ?? null;
  state.rawSpine = state.book.sections ?? spine ?? null;
}
