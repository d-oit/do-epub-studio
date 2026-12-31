import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { buildEpubFromSpec, buildZip, xhtmlDoc, type EpubSpec } from '@do-epub-studio/testkit';
import { ArchiveRejectionError, validateArchive } from '../archive-validator';
import { convertEpubToDraft, EPUB_DRAFT_IMPORT_LIMITS } from '../epub-to-draft';
import { packageEpub3 } from '../packager';
import { readZipEntries } from './fixtures/epub-helpers';

function deterministicBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

function sampleSpec(): EpubSpec {
  return {
    version: '3.0',
    title: 'The Test Book',
    language: 'en',
    uniqueId: 'book1',
    metadataExtras: [
      '<dc:creator>Ada Lovelace</dc:creator>',
      '<dc:publisher>Analytical Press</dc:publisher>',
      '<dc:rights>Public Domain</dc:rights>',
      '<dc:description>An EPUB that exercises the draft conversion.</dc:description>',
    ],
    includeNavDoc: true,
    chapters: [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc(
          '<h1>Introduction</h1><p>Welcome to <em>the</em> book. ' +
            '<script>alert("xss")</script><button onclick="x()" style="background:url(https://evil.example/x)">bad</button>Safe text.</p>' +
            '<svg xmlns="http://www.w3.org/2000/svg"><circle fill="url(https://evil.example/paint.svg#gradient)"/></svg>' +
            '<img src="../assets/cover.png" alt="Cover" />',
          '<title>Intro Title</title>',
        ),
      },
      {
        href: 'chapters/gossip.xhtml',
        title: 'Gossip',
        body: xhtmlDoc('<h2>Gossip Heading</h2><p>Rumors are cheap.</p>'),
      },
    ],
    items: [
      {
        id: 'styles',
        href: 'styles/main.css',
        mediaType: 'text/css',
        data: new TextEncoder().encode('p { color: rgb(0,0,0); }'),
      },
      {
        id: 'fontx',
        href: 'fonts/weird.woff2',
        mediaType: 'font/woff2',
        data: new Uint8Array([1, 2, 3]),
      },
    ],
    manifestExtras: [
      '    <item id="cover" href="assets/cover.png" media-type="image/png" properties="cover-image"/>',
    ],
    extraFiles: [{ name: 'OEBPS/assets/cover.png', data: deterministicBytes(1024), method: 0 }],
  };
}

function buildSampleArchive(): Uint8Array {
  return buildEpubFromSpec(sampleSpec());
}

describe('convertEpubToDraft', () => {
  it('passes validateArchive and maps metadata, chapters, and eligible assets', async () => {
    const archive = buildSampleArchive();
    await expect(validateArchive(archive)).resolves.toBeUndefined();

    const result = await convertEpubToDraft(archive);

    expect(result.publication.title).toBe('The Test Book');
    expect(result.publication.creators).toEqual(['Ada Lovelace']);
    expect(result.publication.language).toBe('en');
    expect(result.publication.identifier).toBe('urn:uuid:00000000-0000-0000-0000-book1');
    expect(result.publication.publisher).toBe('Analytical Press');
    expect(result.publication.rights).toBe('Public Domain');
    expect(result.publication.description).toContain('draft conversion');

    const chapters = result.publication.chapters;
    expect(chapters).toHaveLength(2);
    expect(chapters[0]?.id).toBe('ch1');
    expect(chapters[0]?.title).toBe('Intro Title');
    expect(chapters[0]?.order).toBe(0);
    expect(chapters[1]?.id).toBe('ch2');
    expect(chapters[1]?.title).toBe('Gossip Heading');
    expect(chapters[1]?.order).toBe(1);

    const chapterHtml = chapters[0]?.contentHtml ?? '';
    expect(chapterHtml).toContain('<p>Welcome to <em>the</em> book.');
    expect(chapterHtml).not.toContain('<script');
    expect(chapterHtml).not.toContain('onclick');
    expect(chapterHtml).not.toContain('alert(');
    expect(chapterHtml).not.toContain('style=');
    expect(chapterHtml).not.toContain('url(');
    expect(chapterHtml).toContain('src="asset:');
    expect(chapterHtml).toContain('alt="Cover"');

    expect(result.assets).toHaveLength(2);
    const cover = result.assets.find((asset) => asset.name === 'cover.png');
    expect(chapterHtml).toContain(`src="asset:${cover?.id}"`);
    expect(cover).toBeDefined();
    expect(cover?.mediaType).toBe('image/png');
    expect(cover?.sizeBytes).toBe(1024);
    expect(cover?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(cover?.bytes).toHaveLength(1024);
    const css = result.assets.find((asset) => asset.name === 'main.css');
    expect(css).toBeDefined();
    expect(css?.mediaType).toBe('text/css');

    expect(result.publication.coverImageAssetId).toBe(cover?.id);
    expect(result.publication.stylesheetAssetIds).toEqual([css?.id]);
    expect(result.assetReferencesUnresolved).toBe(0);
    expect(result.truncatedChapters).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes('weird.woff2'))).toBe(true);
  });
  it('resolves duplicate media basenames by archive path', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc('<img src="../a/cover.png"/><img src="../b/cover.png"/>'),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [
      '    <item id="cover-a" href="a/cover.png" media-type="image/png"/>',
      '    <item id="cover-b" href="b/cover.png" media-type="image/png"/>',
    ];
    spec.extraFiles = [
      { name: 'OEBPS/a/cover.png', data: deterministicBytes(64), method: 0 },
      { name: 'OEBPS/b/cover.png', data: deterministicBytes(65), method: 0 },
    ];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const first = result.assets.find((asset) => asset.archivePath === 'OEBPS/a/cover.png');
    const second = result.assets.find((asset) => asset.archivePath === 'OEBPS/b/cover.png');
    const chapterHtml = result.publication.chapters[0]?.contentHtml ?? '';

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first?.id).not.toBe(second?.id);
    expect(chapterHtml).toContain(`src="asset:${first?.id}"`);
    expect(chapterHtml).toContain(`src="asset:${second?.id}"`);
    expect(result.assetReferencesUnresolved).toBe(0);
  });

  it('slugifies and de-duplicates chapter ids from spine idrefs', async () => {
    const spec = sampleSpec();
    spec.spineExtras = ['    <itemref idref="ch1"/>'];
    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    expect(result.publication.chapters.map((chapter) => chapter.id)).toEqual([
      'ch1',
      'ch2',
      'ch1-2',
    ]);
    expect(result.publication.chapters[2]?.order).toBe(2);
  });

  it('falls back to "Chapter N" when a chapter has no title', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/named.xhtml',
        title: 'Named',
        body: xhtmlDoc('<p>No heading here.</p>'),
      },
      {
        href: 'chapters/blank.xhtml',
        title: 'Blank',
        body: xhtmlDoc('<div><p>Still no heading.</p></div>'),
      },
    ];
    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    expect(result.publication.chapters[0]?.title).toBe('Chapter 1');
    expect(result.publication.chapters[1]?.title).toBe('Chapter 2');
  });

  it('truncates oversized chapters and warns', async () => {
    const spec = sampleSpec();
    const longParagraph = `<p>${'word '.repeat(120)}</p>`;
    spec.chapters = [
      {
        href: 'chapters/long.xhtml',
        title: 'Long',
        body: xhtmlDoc(longParagraph),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];
    const result = await convertEpubToDraft(buildEpubFromSpec(spec), {
      chapterContentLimit: 120,
    });
    expect(result.publication.chapters[0]?.contentHtml.length).toBeLessThanOrEqual(120);
    expect(result.warnings.some((warning) => warning.includes('truncated'))).toBe(true);
    expect(result.truncatedChapters).toEqual([result.publication.chapters[0]?.id]);
  });

  it('warns and skips over-limit and non-eligible media', async () => {
    const spec = sampleSpec();
    spec.items = [
      ...(spec.items ?? []),
      {
        id: 'huge',
        href: 'assets/huge.png',
        mediaType: 'image/png',
        data: deterministicBytes(6 * 1024 * 1024),
      },
    ];
    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    expect(result.assets.some((asset) => asset.name === 'huge.png')).toBe(false);
    expect(
      result.warnings.some((warning) => warning.includes('huge.png') && warning.includes('limit')),
    ).toBe(true);
  });

  it('leaves coverImageAssetId unset when the cover is not eligible', async () => {
    const spec = sampleSpec();
    spec.manifestExtras = [
      '    <item id="cover" href="assets/cover.ttf" media-type="font/ttf" properties="cover-image"/>',
    ];
    spec.extraFiles = [{ name: 'OEBPS/assets/cover.ttf', data: deterministicBytes(64), method: 0 }];
    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    expect(result.publication.coverImageAssetId).toBeNull();
    expect(result.warnings.some((warning) => warning.includes('cover'))).toBe(true);
  });

  it('rejects chapters beyond the XML nesting budget', async () => {
    const spec = sampleSpec();
    const depth = EPUB_DRAFT_IMPORT_LIMITS.maxXmlNestingDepth + 1;
    const nested = `${'<span>'.repeat(depth)}text${'</span>'.repeat(depth)}`;
    spec.chapters = [{ href: 'chapters/deep.xhtml', title: 'Deep', body: xhtmlDoc(nested) }];
    await expect(convertEpubToDraft(buildEpubFromSpec(spec))).rejects.toMatchObject({
      code: 'EPUB_IMPORT_LIMIT',
    });
  });

  it('rejects chapters beyond the total XML element budget', async () => {
    const spec = sampleSpec();
    const body = '<span/>'.repeat(EPUB_DRAFT_IMPORT_LIMITS.maxXmlElementCount + 1);
    spec.chapters = [{ href: 'chapters/many.xhtml', title: 'Many', body: xhtmlDoc(body) }];
    await expect(convertEpubToDraft(buildEpubFromSpec(spec))).rejects.toMatchObject({
      code: 'EPUB_IMPORT_LIMIT',
    });
  });

  // --- Cross-chapter link remapping (#1701) ---

  it('rewrites cross-chapter links to internal chapter: refs during import', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc(
          '<h1>Intro</h1><p>See <a href="gossip.xhtml#rumors">the gossip chapter</a> and ' +
            '<a href="gossip.xhtml">the gossip chapter (no fragment)</a>.</p>',
        ),
      },
      {
        href: 'chapters/gossip.xhtml',
        title: 'Gossip',
        body: xhtmlDoc('<h2 id="rumors">Gossip</h2><p>Rumors are cheap.</p>'),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const introHtml = result.publication.chapters[0]?.contentHtml ?? '';
    const gossipId = result.publication.chapters[1]?.id;

    expect(gossipId).toBeDefined();
    // Cross-chapter link with fragment → chapter:ID#fragment
    expect(introHtml).toContain(`href="chapter:${gossipId}#rumors"`);
    // Cross-chapter link without fragment → chapter:ID
    expect(introHtml).toContain(`href="chapter:${gossipId}"`);
    expect(result.unresolvedChapterRefs).toBe(0);
  });

  it('resolves chapter: refs to generated paths during packaging', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc(
          '<h1>Intro</h1><p>See <a href="gossip.xhtml#rumors">the gossip chapter</a>.</p>',
        ),
      },
      {
        href: 'chapters/gossip.xhtml',
        title: 'Gossip',
        body: xhtmlDoc('<h2 id="rumors">Gossip</h2><p>Rumors are cheap.</p>'),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const gossipId = result.publication.chapters[1]?.id;
    expect(gossipId).toBeDefined();

    // Package the imported publication back to EPUB.
    const packaged = await packageEpub3(result.publication, [], {
      identifier: 'urn:uuid:test-link-remap',
      modifiedAt: '2026-01-01T00:00:00.000Z',
    });

    // Read back the packed chapter and verify the link resolves to the generated path.
    const entries = readZipEntries(Buffer.from(packaged));
    const introEntry = entries.get(`OEBPS/chapters/${result.publication.chapters[0]?.id}.xhtml`);
    expect(introEntry).toBeDefined();
    const introXml = introEntry?.toString('utf-8') ?? '';
    // The chapter: ref should be resolved to the relative generated path.
    expect(introXml).toContain(`href="${gossipId}.xhtml#rumors"`);
    expect(introXml).not.toContain('chapter:');
  });

  it('preserves fragment-only links as same-chapter references', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc('<h1 id="top">Intro</h1><p>Back to <a href="#top">the top</a>.</p>'),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const html = result.publication.chapters[0]?.contentHtml ?? '';
    // Fragment-only links are same-chapter refs and should be preserved as-is.
    expect(html).toContain('href="#top"');
    expect(result.unresolvedChapterRefs).toBe(0);
  });

  it('strips cross-chapter links to unknown targets and counts them', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc(
          '<h1>Intro</h1><p>See <a href="nonexistent.xhtml#foo">missing chapter</a>.</p>',
        ),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const html = result.publication.chapters[0]?.contentHtml ?? '';
    // The link to a non-spine target should be stripped (safe no-op).
    expect(html).not.toContain('nonexistent.xhtml');
    expect(html).not.toContain('chapter:');
    expect(result.unresolvedChapterRefs).toBe(1);
    expect(
      result.warnings.some((w) => w.includes('cross-chapter link') && w.includes('removed')),
    ).toBe(true);
  });

  it('preserves external and mailto links unchanged', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc(
          '<h1>Intro</h1><p><a href="mailto:author@example.com">Email</a> and ' +
            '<a href="#local">local</a>.</p>',
        ),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const html = result.publication.chapters[0]?.contentHtml ?? '';
    expect(html).toContain('href="mailto:author@example.com"');
    expect(html).toContain('href="#local"');
    expect(result.unresolvedChapterRefs).toBe(0);
  });

  it('handles duplicate fragment IDs across chapters by document identity', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'chapters/ch1.xhtml',
        title: 'Chapter 1',
        body: xhtmlDoc(
          '<h1 id="section">One</h1><p>See <a href="ch2.xhtml#section">ch2 section</a>.</p>',
        ),
      },
      {
        href: 'chapters/ch2.xhtml',
        title: 'Chapter 2',
        body: xhtmlDoc(
          '<h1 id="section">Two</h1><p>See <a href="ch1.xhtml#section">ch1 section</a>.</p>',
        ),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const ch1Id = result.publication.chapters[0]?.id;
    const ch2Id = result.publication.chapters[1]?.id;
    const ch1Html = result.publication.chapters[0]?.contentHtml ?? '';
    const ch2Html = result.publication.chapters[1]?.contentHtml ?? '';

    // Each chapter's link should point to the OTHER chapter's ID, not resolved
    // by a global first-matching-ID lookup.
    expect(ch1Html).toContain(`href="chapter:${ch2Id}#section"`);
    expect(ch2Html).toContain(`href="chapter:${ch1Id}#section"`);
    expect(result.unresolvedChapterRefs).toBe(0);
  });

  it('handles nested source folders and ../ paths in cross-chapter links', async () => {
    const spec = sampleSpec();
    spec.chapters = [
      {
        href: 'text/ch1.xhtml',
        title: 'Chapter 1',
        body: xhtmlDoc(
          '<h1>One</h1><p>See <a href="../text/ch2.xhtml#target">ch2</a> and ' +
            '<a href="sub/ch3.xhtml">ch3</a>.</p>',
        ),
      },
      {
        href: 'text/ch2.xhtml',
        title: 'Chapter 2',
        body: xhtmlDoc('<h1 id="target">Two</h1>'),
      },
      {
        href: 'text/sub/ch3.xhtml',
        title: 'Chapter 3',
        body: xhtmlDoc('<h1>Three</h1><p>Back to <a href="../ch1.xhtml">ch1</a>.</p>'),
      },
    ];
    spec.items = [];
    spec.manifestExtras = [];
    spec.extraFiles = [];

    const result = await convertEpubToDraft(buildEpubFromSpec(spec));
    const ch1Id = result.publication.chapters[0]?.id;
    const ch2Id = result.publication.chapters[1]?.id;
    const ch3Id = result.publication.chapters[2]?.id;
    const ch1Html = result.publication.chapters[0]?.contentHtml ?? '';
    const ch3Html = result.publication.chapters[2]?.contentHtml ?? '';

    expect(ch1Html).toContain(`href="chapter:${ch2Id}#target"`);
    expect(ch1Html).toContain(`href="chapter:${ch3Id}"`);
    expect(ch3Html).toContain(`href="chapter:${ch1Id}"`);
    expect(result.unresolvedChapterRefs).toBe(0);
  });
});

describe('convertEpubToDraft archive boundary (validateArchive)', () => {
  it('rejects path traversal entries', async () => {
    const spec = sampleSpec();
    spec.extraFiles = [{ name: 'OEBPS/../evil.txt', data: new Uint8Array([1]), method: 0 }];
    const archive = buildEpubFromSpec(spec);
    await expect(validateArchive(archive)).rejects.toBeInstanceOf(ArchiveRejectionError);
  });

  it('rejects zip-bomb-shaped entries', async () => {
    const archive = buildZip([
      { name: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), method: 0 },
      { name: 'payload.bin', data: new Uint8Array(1024 * 1024), method: 8 },
    ]);
    await expect(validateArchive(archive)).rejects.toBeInstanceOf(ArchiveRejectionError);
  });
});
