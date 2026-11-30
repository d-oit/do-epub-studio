import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createEpubLoader, extractCfi } from '../epub-loader';
import { isValidCfi } from '../cfi-validation';

const mockArrayBuffer = new ArrayBuffer(0);
vi.stubGlobal(
  'fetch',
  vi.fn().mockResolvedValue({
    ok: true,
    arrayBuffer: vi.fn().mockResolvedValue(mockArrayBuffer),
  }),
);

vi.mock('../archive-validator', () => ({
  validateArchive: vi.fn().mockResolvedValue(undefined),
}));

// Mock epubjs module - vi.mock is hoisted so all definitions must be inside
vi.mock('@intity/epub-js', () => {
  const mockRendition = {
    on: vi.fn(),
    off: vi.fn(),
    display: vi.fn().mockResolvedValue(undefined),
    prev: vi.fn().mockResolvedValue(undefined),
    next: vi.fn().mockResolvedValue(undefined),
    clear: vi.fn(),
    resize: vi.fn(),
    getContents: vi.fn().mockReturnValue(null),
    destroy: vi.fn<() => void>(),
    hooks: {
      content: {
        register: vi.fn(),
      },
      render: {
        register: vi.fn(),
      },
    },
  };

  const mockBook = {
    opened: Promise.resolve(),
    loaded: {
      spine: Promise.resolve([
        { index: 0, href: 'chapter1.xhtml', properties: ['page-spread-right'] },
        { index: 1, href: 'chapter2.xhtml' },
      ]),
      navigation: Promise.resolve({
        toc: [
          { label: 'Chapter 1', href: 'chapter1.xhtml' },
          { label: 'Chapter 2', href: 'chapter2.xhtml' },
        ],
      }),
      metadata: Promise.resolve(
        new Map([
          ['title', 'Test Book'],
          ['creator', 'Test Author'],
          ['language', 'en'],
          ['publisher', 'Test Publisher'],
          ['description', 'A test book'],
        ]),
      ),
    },
    packaging: { direction: 'default', metadata: new Map() },
    rendition: null as { destroy: () => void } | null,
    renderTo: vi.fn().mockImplementation(() => {
      mockBook.rendition = mockRendition;
      return mockRendition;
    }),
    destroy: vi.fn(() => {
      mockBook.rendition?.destroy();
      mockBook.rendition = null;
    }),
  };

  const ePub = vi.fn().mockReturnValue(mockBook);

  return { default: ePub, __mockRendition: mockRendition, __mockBook: mockBook };
});

// Get mock references after hoisting
interface MockBook {
  opened: Promise<void>;
  loaded: {
    metadata: Promise<Map<string, string> | undefined>;
    spine: Promise<unknown>;
  };
  renderTo: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  rendition: { destroy: () => void } | null;
  packaging: { direction: string; metadata: Map<string, string> };
}

const epubjsMock = vi.mocked((await import('@intity/epub-js')) as unknown) as {
  __mockRendition: {
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    display: ReturnType<typeof vi.fn>;
    prev: ReturnType<typeof vi.fn>;
    next: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    getContents: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  };
  __mockBook: MockBook;
};

describe('extractCfi', () => {
  it('extracts cfi from text containing epubcfi', () => {
    const result = extractCfi('Start epubcfi(/6/4[chap1]) end');
    expect(result).toBe('epubcfi(/6/4[chap1])');
  });

  it('returns null for text without cfi', () => {
    const result = extractCfi('no cfi here');
    expect(result).toBeNull();
  });

  it('extracts first cfi when multiple present', () => {
    const result = extractCfi('epubcfi(/6/4) and epubcfi(/6/10)');
    expect(result).toBe('epubcfi(/6/4)');
  });
});

describe('isValidCfi', () => {
  it('returns true for valid cfi', () => {
    expect(isValidCfi('epubcfi(/6/4)')).toBe(true);
  });

  it('returns true for cfi with idref', () => {
    expect(isValidCfi('epubcfi(/6/4[chap1ref])')).toBe(true);
  });

  it('returns true for complex cfi', () => {
    expect(isValidCfi('epubcfi(/6/12!/4/2[p001]/2/1:0)')).toBe(true);
  });

  it('returns false for plain string', () => {
    expect(isValidCfi('not-a-cfi')).toBe(false);
  });

  it('returns false for cfi without epubcfi prefix', () => {
    expect(isValidCfi('(/6/4)')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isValidCfi('')).toBe(false);
  });
});

describe('createEpubLoader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    epubjsMock.__mockBook.packaging = { direction: 'default', metadata: new Map() };
    epubjsMock.__mockBook.loaded.metadata = Promise.resolve(
      new Map([
        ['title', 'Test Book'],
        ['creator', 'Test Author'],
        ['language', 'en'],
        ['publisher', 'Test Publisher'],
        ['description', 'A test book'],
      ]),
    );
    epubjsMock.__mockBook.loaded.spine = Promise.resolve([
      { index: 0, href: 'chapter1.xhtml', properties: ['page-spread-right'] },
      { index: 1, href: 'chapter2.xhtml' },
    ]);
    epubjsMock.__mockBook.rendition = null;
  });

  it('creates a loader with null rendition initially', () => {
    const loader = createEpubLoader();
    expect(loader.rendition).toBeNull();
  });

  it('returns initial empty metadata before load', () => {
    const loader = createEpubLoader();
    expect(loader.getMetadata()).toEqual({ title: '' });
    expect(loader.getToc()).toEqual([]);
    expect(loader.getSpineItems()).toEqual([]);
    expect(loader.getProgress()).toBeNull();
  });

  it('throws on createRendition before load', () => {
    const loader = createEpubLoader();
    expect(() => loader.createRendition(document.createElement('div'))).toThrow(
      'Book not loaded. Call load() first.',
    );
  });

  it('parses toc, spine, and metadata on load', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const toc = loader.getToc();
    expect(toc).toHaveLength(2);
    expect(toc[0]?.label).toBe('Chapter 1');
    expect(toc[0]?.href).toBe('chapter1.xhtml');

    const spine = loader.getSpineItems();
    expect(spine).toHaveLength(2);
    expect(spine[0]?.href).toBe('chapter1.xhtml');
    expect(spine[1]?.index).toBe(1);

    const metadata = loader.getMetadata();
    expect(metadata.title).toBe('Test Book');
    expect(metadata.creator).toBe('Test Author');
    expect(metadata.language).toBe('en');
  });

  it('reads spine items from an EPUB.js Map in manifest order', async () => {
    epubjsMock.__mockBook.loaded.spine = Promise.resolve(
      new Map([
        ['chapter-1', { index: 0, href: 'chapter1.xhtml', properties: ['page-spread-right'] }],
        ['chapter-2', { index: 1, href: 'chapter2.xhtml' }],
      ]),
    );
    const loader = createEpubLoader();
    try {
      await loader.load('test.epub');
      expect(loader.getSpineItems().map(({ index, href }) => ({ index, href }))).toEqual([
        { index: 0, href: 'chapter1.xhtml' },
        { index: 1, href: 'chapter2.xhtml' },
      ]);
    } finally {
      loader.destroy();
    }
  });
  it('falls back to package metadata when loaded metadata is missing', async () => {
    epubjsMock.__mockBook.loaded.metadata = Promise.resolve(undefined);
    epubjsMock.__mockBook.packaging.metadata = new Map([
      ['title', 'Package Metadata Book'],
      ['creator', 'Package Author'],
      ['language', 'en-GB'],
    ]);
    const loader = createEpubLoader();
    try {
      await loader.load('test.epub');
      expect(loader.getMetadata()).toMatchObject({
        title: 'Package Metadata Book',
        creator: 'Package Author',
        language: 'en-GB',
      });
    } finally {
      loader.destroy();
    }
  });

  it('detects default direction from packaging', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.direction).toBe('default');
  });

  it('detects rtl direction from packaging', async () => {
    epubjsMock.__mockBook.packaging = { direction: 'rtl', metadata: new Map() };
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.direction).toBe('rtl');
  });

  it('detects ltr direction from packaging', async () => {
    epubjsMock.__mockBook.packaging = { direction: 'ltr', metadata: new Map() };
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.direction).toBe('ltr');
  });

  it('detects pre-paginated fixed layout from packaging metadata', async () => {
    epubjsMock.__mockBook.packaging = {
      direction: 'default',
      metadata: new Map([['layout', 'pre-paginated']]),
    };
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.fixedLayout).toBeDefined();
    expect(metadata.fixedLayout?.layout).toBe('pre-paginated');
  });

  it('detects reflowable layout from packaging metadata', async () => {
    epubjsMock.__mockBook.packaging = {
      direction: 'default',
      metadata: new Map([['layout', 'reflowable']]),
    };
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.fixedLayout).toBeDefined();
    expect(metadata.fixedLayout?.layout).toBe('reflowable');
  });

  it('sets undefined fixedLayout when no layout in metadata', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.fixedLayout).toBeUndefined();
  });
  it('returns media overlays manifest via getMediaOverlays()', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');
    const manifest = await loader.getMediaOverlays();
    expect(manifest).toBeDefined();
    expect(manifest.hasMediaOverlays).toBe(false);
  });

  it('returns renditions via getRenditions() and getActiveRendition()', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');
    const renditions = await loader.getRenditions();
    expect(renditions).toBeDefined();
    expect(Array.isArray(renditions)).toBe(true);
  });

  it('parses orientation and spread from packaging metadata', async () => {
    epubjsMock.__mockBook.packaging = {
      direction: 'default',
      metadata: new Map([
        ['layout', 'pre-paginated'],
        ['orientation', 'landscape'],
        ['spread', 'none'],
      ]),
    };
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.fixedLayout?.orientation).toBe('landscape');
    expect(metadata.fixedLayout?.spread).toBe('none');
  });

  it('parses viewport from packaging metadata', async () => {
    epubjsMock.__mockBook.packaging = {
      direction: 'default',
      metadata: new Map([
        ['layout', 'pre-paginated'],
        ['viewport', 'width=1024,height=768'],
      ]),
    };
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const metadata = loader.getMetadata();
    expect(metadata.fixedLayout?.viewport).toBe('width=1024,height=768');
  });

  it('throws on load after destroy', async () => {
    const loader = createEpubLoader();
    loader.destroy();

    await expect(loader.load('test.epub')).rejects.toThrow('EpubLoader has been destroyed');
  });

  it('destroys the rendition once through its owning book', async () => {
    const loader = createEpubLoader();
    const renditionDestroy = epubjsMock.__mockRendition.destroy;
    await loader.load('test.epub');
    loader.createRendition(document.createElement('div'));

    loader.destroy();
    loader.destroy();

    expect(epubjsMock.__mockBook.destroy).toHaveBeenCalledTimes(1);
    expect(renditionDestroy).toHaveBeenCalledTimes(1);
  });

  it('restores the previous pagehide handler before destroying its rendition', async () => {
    const originalHandler = window.onpagehide;
    const previousHandler = vi.fn();
    const renditionHandler = vi.fn();
    window.onpagehide = previousHandler;
    epubjsMock.__mockRendition.display.mockImplementationOnce(() => {
      window.onpagehide = renditionHandler;
      return Promise.resolve();
    });
    const loader = createEpubLoader();
    const renditionDestroy = epubjsMock.__mockRendition.destroy;

    try {
      await loader.load('test.epub');
      const rendition = loader.createRendition(document.createElement('div'));
      await rendition.display();
      loader.destroy();

      expect(window.onpagehide).toBe(previousHandler);
      expect(renditionDestroy).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
      window.onpagehide = originalHandler;
    }
  });

  // GOAP-224 A7: destroy() may run while loadInner is awaiting (reader
  // unmount). The remaining awaits must bail out before writing any instance
  // state so a destroyed loader cannot resurrect `book`/raws after teardown.
  it('does not write state when destroy() runs mid-load (A7)', async () => {
    const { promise: deferredOpened, resolve: resolveOpened } = Promise.withResolvers<void>();
    epubjsMock.__mockBook.opened = deferredOpened;

    const loader = createEpubLoader();
    const loadPromise = loader.load('test.epub');

    // Flush microtasks: awaiting resolved promises yields to the microtask
    // queue, running the loadInner chain (fallback worker parse resolves then
    // blocks on the held `book.opened` deferred). No real timers are needed.
    await Promise.resolve();
    await Promise.resolve();

    loader.destroy();
    resolveOpened();

    // loadInner must return cleanly rather than write rawNav/rawSpine/book
    // after destroy; the destroyed loader stays null.
    await expect(loadPromise).resolves.toBeUndefined();
    expect(loader.getBook()).toBeNull();
    expect(loader.getToc()).toEqual([]);
    expect(loader.getSpineItems()).toEqual([]);
    expect(loader.getMetadata()).toEqual({ title: '' });
  });

  it('emits events via onEvent callback', async () => {
    const events: Array<{ event: string; data: unknown }> = [];
    const loader = createEpubLoader({
      onEvent: (event, data) => {
        events.push({ event, data });
      },
    });
    await loader.load('test.epub');
    loader.createRendition(document.createElement('div'));

    // Simulate relocated event from the mocked rendition
    const mockRendition = epubjsMock.__mockRendition;
    const relocatedCall = mockRendition.on.mock.calls.find(
      (call: unknown[]) => call[0] === 'relocated',
    ) as [string, (data: unknown) => void] | undefined;
    if (relocatedCall) {
      const callback = relocatedCall[1];
      callback({
        start: {
          cfi: 'epubcfi(/6/4)',
          percentage: 0.25,
          displayed: { page: 1 },
          href: 'chapter1.xhtml',
        },
      });
    }

    expect(events.some((e) => e.event === 'relocated')).toBe(true);
  });

  it('exposes the loaded book via getBook and preserves rendition event bridging', async () => {
    const events: Array<{ event: string; data: unknown }> = [];
    const loader = createEpubLoader({
      onEvent: (event, data) => {
        events.push({ event, data });
      },
    });

    await loader.load('test.epub');

    const book = loader.getBook();
    expect(book).not.toBeNull();
    expect(book).toBe(epubjsMock.__mockBook);

    const handle = loader.createRendition(document.createElement('div'));
    expect(epubjsMock.__mockBook.renderTo).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ manager: 'default' }),
    );
    const mockRendition = epubjsMock.__mockRendition;
    const startedCall = mockRendition.on.mock.calls.find(
      (call: unknown[]) => call[0] === 'started',
    ) as [string, (data: unknown) => void] | undefined;

    expect(startedCall).toBeDefined();
    if (startedCall !== undefined) {
      startedCall[1](null);
    }

    expect(events.some((e) => e.event === 'started')).toBe(true);
    expect(handle).not.toBeNull();
  });

  it('clears current views before resizing the rendition', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const handle = loader.createRendition(document.createElement('div'));
    handle.resize(390, 844);

    const rendition = epubjsMock.__mockRendition;
    expect(rendition.clear).toHaveBeenCalledOnce();
    expect(rendition.resize).toHaveBeenCalledWith(390, 844);
    const clearCallOrder = rendition.clear.mock.invocationCallOrder[0];
    const resizeCallOrder = rendition.resize.mock.invocationCallOrder[0];
    if (clearCallOrder === undefined || resizeCallOrder === undefined) {
      throw new Error('Expected clear and resize call order');
    }
    expect(clearCallOrder).toBeLessThan(resizeCallOrder);
  });
  it('returns defensive copies of arrays', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const toc1 = loader.getToc();
    const toc2 = loader.getToc();
    expect(toc1).not.toBe(toc2);

    const spine1 = loader.getSpineItems();
    const spine2 = loader.getSpineItems();
    expect(spine1).not.toBe(spine2);
  });

  it('throws on setProgress without rendition', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    await expect(loader.setProgress('epubcfi(/6/4)')).rejects.toThrow(
      'Rendition not created. Call createRendition() first.',
    );
  });

  it('reuses existing rendition handle', async () => {
    const loader = createEpubLoader();
    await loader.load('test.epub');

    const container1 = document.createElement('div');
    const container2 = document.createElement('div');

    const handle1 = loader.createRendition(container1);
    const handle2 = loader.createRendition(container2);

    expect(handle1).toBe(handle2);
    expect(epubjsMock.__mockBook.renderTo).toHaveBeenCalledTimes(1);
  });

  it('registers and removes event listeners', () => {
    const loader = createEpubLoader();
    const handler = vi.fn();

    loader.on('custom', handler);
    loader.off('custom', handler);
  });

  it('reports load failures via optional onLog callback without writing raw console.error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onLog = vi.fn();
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error('corrupt archive'));

    const loader = createEpubLoader({ onLog });
    await expect(loader.load('broken.epub')).rejects.toThrow('Failed to load EPUB:');

    expect(onLog).toHaveBeenCalledTimes(1);
    expect(onLog).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'error',
        event: 'epub-loader.error',
        traceId: expect.any(String),
        spanId: expect.any(String),
      }),
    );
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
