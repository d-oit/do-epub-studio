import { Buffer } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthorPublication } from '@do-epub-studio/shared';
import { createEpubLoader } from '../epub-loader';
import { packageEpub3, type PackagedAsset, type PackagerOptions } from '../packager';
import { flattenToc } from '../toc';
import { readZipEntries } from './fixtures/epub-helpers';

/**
 * packageEpub3 -> createEpubLoader round-trip contract: a saved authoring
 * publication snapshot packages into an EPUB that the real loader parses back
 * with intact metadata, TOC, spine and embedded asset bytes.
 *
 * This coverage previously lived in apps/tests/authoring-workspace.spec.ts as
 * an in-browser `/@fs/` dynamic import of the TypeScript sources, which cannot
 * run under PLAYWRIGHT_MODE=preview (the CI e2e-full lane) because the preview
 * server does not serve dev-module `/@fs/` paths. Logic contracts belong in
 * the unit layer anyway (testing pyramid); the E2E spec keeps the UI-flow
 * assertions (preview renders, viewports, conflict recovery, publish).
 *
 * The publication intentionally has no cover image: epub.js resolves covers
 * through URL.createObjectURL, which Node cannot provide, and cover rendering
 * is already covered by browser-level tests.
 *
 * Manifest image assets make epub.js `resources.unpack` mint blob URLs via
 * URL.createObjectURL, which the vitest Node environment implements
 * incompatibly (its compat shim throws on epub.js Blobs, leaving
 * `book.opened` pending forever). Stub both URL helpers for this file; no
 * assertion depends on the minted URLs.
 */

const IMAGE_ID = '11111111-1111-4111-8111-111111111111';
const STYLESHEET_ID = '22222222-2222-4222-8222-222222222222';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CSS_BYTES = new TextEncoder().encode('p { color: #123456; }');

const publication: AuthorPublication = {
  title: 'Authoring E2E Book',
  creators: ['Ada Lovelace', 'Augusta King'],
  language: 'en-GB',
  identifier: 'urn:uuid:authoring-e2e-final',
  description: 'A finished publication with local assets.',
  publisher: 'Analytical Press',
  rights: 'Public Domain',
  coverImageAssetId: null,
  stylesheetAssetIds: [STYLESHEET_ID],
  chapters: [
    {
      id: 'chapter-prologue',
      title: 'Prologue: The Awakening',
      order: 0,
      contentHtml: `<h2>Reader preview heading</h2><p>Latest manuscript snapshot before preview.</p><img src="asset:${IMAGE_ID}" alt="Diagram">`,
    },
    {
      id: 'chapter-1',
      title: 'Chapter 1',
      order: 1,
      contentHtml: '<p>Initial chapter text.</p>',
    },
  ],
};

const assets: PackagedAsset[] = [
  { id: IMAGE_ID, data: PNG_BYTES, mediaType: 'image/png' },
  { id: STYLESHEET_ID, data: CSS_BYTES, mediaType: 'text/css' },
];

const options: PackagerOptions = {
  identifier: 'urn:uuid:5d1f4318-e9f2-4e6b-89fd-2cb8f2e6398d',
  modifiedAt: '2026-01-01T00:00:00.000Z',
};

function toUint8Array(buf: Uint8Array): Uint8Array {
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return new Uint8Array(ab);
}

/** Disable the web worker so the loader uses its documented main-thread
 * fallback (ADR-218 §6): Node's worker bridge re-uses the transferred buffer's
 * detached slab in this environment, which corrupts fixture parsing. The
 * fallback path still runs the real archive validation and epub.js parsing. */
async function withMainThreadFallback<T>(fn: () => Promise<T>): Promise<T> {
  const hasWorker = typeof globalThis.Worker !== 'undefined';
  const original = globalThis.Worker;
  if (hasWorker) {
    Object.defineProperty(globalThis, 'Worker', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  }
  try {
    return await fn();
  } finally {
    if (hasWorker) {
      Object.defineProperty(globalThis, 'Worker', {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  }
}

describe('packageEpub3 -> createEpubLoader round-trip', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads a packaged authoring publication with intact metadata, TOC, spine and asset bytes', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-resource');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const epubBytes = await packageEpub3(publication, assets, options);
    const loader = createEpubLoader();
    try {
      await withMainThreadFallback(() => loader.load(toUint8Array(epubBytes)));
      expect(loader.getBook()).not.toBeNull();

      // epub.js surfaces the last dc:creator element as metadata.creator.
      expect(loader.getMetadata()).toMatchObject({
        title: 'Authoring E2E Book',
        creator: 'Augusta King',
        language: 'en-GB',
      });

      const expectedChapters = [...publication.chapters]
        .sort((left, right) => left.order - right.order)
        .map(({ id, title }) => ({ id, title }));
      const toc = flattenToc(loader.getToc());
      expect(toc.map((item) => item.label)).toEqual(expectedChapters.map((c) => c.title));
      const tocChapterIds = toc.map(
        (item) => expectedChapters.find((c) => item.href.includes(c.id))?.id,
      );
      expect(tocChapterIds).toEqual(expectedChapters.map((c) => c.id));
      const spineChapterIds = loader
        .getSpineItems()
        .map((item) => expectedChapters.find((c) => item.href.includes(c.id))?.id);
      expect(spineChapterIds).toEqual(expectedChapters.map((c) => c.id));

      // Embedded asset bytes survive packaging (read straight from the zip;
      // the loader's own load flow already exercises archive.getText).
      const entries = readZipEntries(Buffer.from(epubBytes));
      const stylesheet = entries.get(`OEBPS/styles/${STYLESHEET_ID}.css`);
      expect(stylesheet?.toString('utf-8')).toContain('#123456');
      const image = entries.get(`OEBPS/assets/${IMAGE_ID}.png`);
      expect(image?.byteLength).toBe(PNG_BYTES.length);
    } finally {
      loader.destroy();
    }
  }, 30_000);
});
