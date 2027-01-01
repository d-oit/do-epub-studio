import { Buffer } from 'node:buffer';
import { deflateRawSync } from 'node:zlib';

/**
 * Deterministic, in-test EPUB builder for the screen-reader acceptance session
 * (issue #1650, GOAP-1017). The fixture is a synthetic reflowable EPUB 3.0
 * publication engineered so a human tester using NVDA or VoiceOver can verify
 * every structural prerequisite the manual session depends on:
 *
 * - Correct heading hierarchy (h1 -> h2 -> h3, no skipped levels)
 * - In-content links with discernible text
 * - EPUB landmarks (bodymatter, toc)
 * - Ordered and unordered lists
 * - A data table with caption, column/row headers, and scope attributes
 * - Language changes marked with `lang` attributes
 * - An informative image with a useful `alt`
 * - Multiple spine chapters for contents-dialog chapter switching
 *
 * All content is original generated text. No private EPUB text, no user data.
 * The fixture contains no scripts and makes no network requests.
 */

export const SCREEN_READER_FIXTURE_ID = 'screen-reader-reflow' as const;

export interface ScreenReaderFixtureMeta {
  id: typeof SCREEN_READER_FIXTURE_ID;
  title: string;
  identifier: string;
  language: string;
  chapterCount: number;
  description: string;
}

export const SCREEN_READER_FIXTURE_META: ScreenReaderFixtureMeta = {
  id: SCREEN_READER_FIXTURE_ID,
  title: 'Accessible Reading Journey',
  identifier: 'urn:uuid:screen-reader-reflow-0001',
  language: 'en',
  chapterCount: 3,
  description:
    'Synthetic reflowable EPUB 3.0 fixture for manual NVDA/VoiceOver acceptance. ' +
    'Three chapters with hierarchical headings, in-content links, lists, a data ' +
    'table with headers, language changes, and an informative image.',
};

interface ChapterSpec {
  id: string;
  href: string;
  title: string;
  bodyHtml: string;
}

const CHAPTERS: ChapterSpec[] = [
  {
    id: 'c1',
    href: 'chapter1.xhtml',
    title: 'Getting Started',
    bodyHtml: [
      '<h1 id="ch1-title">Getting Started</h1>',
      '<p>This is the opening chapter of a synthetic accessibility test publication. ',
      'It exists so that screen-reader behavior can be observed and recorded.</p>',
      '<h2 id="ch1-section-1">Orientation</h2>',
      '<p>Use the headings list to move between sections. The next heading is a ',
      'third-level heading nested under this section.</p>',
      '<h3 id="ch1-section-1-1">A Deeper Level</h3>',
      '<p>This third-level heading must not be skipped when navigating by heading. ',
      'See the <a href="chapter2.xhtml">second chapter</a> for link navigation, or ',
      'return to the <a href="#ch1-title">top of this chapter</a>.</p>',
      '<h2 id="ch1-section-2">A Simple List</h2>',
      '<p>The following unordered list has three items:</p>',
      '<ul>',
      '<li>First list item with plain text.</li>',
      '<li>Second list item containing a <a href="#ch1-section-2">self-referencing link</a>.</li>',
      '<li>Third and final list item.</li>',
      '</ul>',
    ].join('\n'),
  },
  {
    id: 'c2',
    href: 'chapter2.xhtml',
    title: 'Data and Language',
    bodyHtml: [
      '<h1 id="ch2-title">Data and Language</h1>',
      '<p>This chapter exercises table navigation and language switching. ',
      'Return to <a href="chapter1.xhtml">the first chapter</a> or continue to ',
      '<a href="chapter3.xhtml">the third chapter</a>.</p>',
      '<h2 id="ch2-table">Rainfall Data Table</h2>',
      '<p>The table below has a caption, column headers, and row headers:</p>',
      '<table>',
      '<caption>Seasonal rainfall in millimetres</caption>',
      '<thead>',
      '<tr><th scope="col">Season</th><th scope="col">Rainfall (mm)</th><th scope="col">Notes</th></tr>',
      '</thead>',
      '<tbody>',
      '<tr><th scope="row">Spring</th><td>12</td><td>Mild and wet</td></tr>',
      '<tr><th scope="row">Summer</th><td>45</td><td>Dry spell in July</td></tr>',
      '<tr><th scope="row">Autumn</th><td>78</td><td>Wettest season</td></tr>',
      '<tr><th scope="row">Winter</th><td>23</td><td>Snow possible</td></tr>',
      '</tbody>',
      '</table>',
      '<h2 id="ch2-lang">Language Changes</h2>',
      '<p>The publication language is English. The following phrases mark language ',
      'changes that a screen reader should announce: <span lang="fr">Bonjour, comment ',
      'allez-vous?</span> and <span lang="de">Guten Tag, wie geht es Ihnen?</span>.</p>',
      '<h2 id="ch2-ordered">An Ordered List</h2>',
      '<ol>',
      '<li>Step one: open the contents dialog.</li>',
      '<li>Step two: select a chapter link.</li>',
      '<li>Step three: verify focus returns to the contents button.</li>',
      '</ol>',
    ].join('\n'),
  },
  {
    id: 'c3',
    href: 'chapter3.xhtml',
    title: 'Images and Landmarks',
    bodyHtml: [
      '<h1 id="ch3-title">Images and Landmarks</h1>',
      '<p>This final chapter contains an informative image and closes the reading ',
      'journey. Go back to <a href="chapter2.xhtml">the data chapter</a> or to ',
      '<a href="chapter1.xhtml">the first chapter</a>.</p>',
      '<h2 id="ch3-image">An Informative Image</h2>',
      '<p>The image below is a simple generated diagram. Its alternative text ',
      'conveys the same information as the surrounding paragraph.</p>',
      '<p><img src="diagram.svg" alt="A blue circle above a green square, connected by a vertical line" width="120" height="120"/></p>',
      '<h2 id="ch3-summary">Summary</h2>',
      '<p>When you reach this paragraph you have traversed all three chapters. ',
      'The reading order should have been: chapter one headings and list, chapter ',
      'two table and language changes, then this chapter\'s image and summary.</p>',
    ].join('\n'),
  },
];

const DIAGRAM_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">',
  '<circle cx="60" cy="30" r="20" fill="blue"/>',
  '<line x1="60" y1="50" x2="60" y2="70" stroke="black" stroke-width="2"/>',
  '<rect x="40" y="70" width="40" height="40" fill="green"/>',
  '</svg>',
].join('');

// ---------------------------------------------------------------------------
// ZIP packing (deterministic; mirrors multilingual-epub-factory.ts)
// ---------------------------------------------------------------------------

interface ZipFile {
  name: string;
  data: Buffer;
  method: number;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  for (const byte of buf) {
    const t = table[(crc ^ byte) & 0xff];
    crc = (t ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function packZip(files: ZipFile[]): Buffer {
  const localBlocks: Buffer[] = [];
  const centralBlocks: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameB = Buffer.from(file.name);
    const raw = file.data;
    const compressed = file.method === 0 ? raw : deflateRawSync(raw);
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(file.method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameB.length, 26);
    lh.writeUInt16LE(0, 28);
    localBlocks.push(Buffer.concat([lh, nameB]));
    localBlocks.push(compressed);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(file.method, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameB.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralBlocks.push(Buffer.concat([ch, nameB]));

    offset += 30 + nameB.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralBlocks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localBlocks, centralDir, eocd]);
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function chapterDocument(chapter: ChapterSpec): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><title>${escapeXml(chapter.title)}</title></head>
<body>${chapter.bodyHtml}</body>
</html>`;
}

function navDocument(): string {
  const tocEntries = CHAPTERS.map(
    (c) => `<li><a href="${c.href}">${escapeXml(c.title)}</a></li>`,
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><title>Navigation</title></head>
<body>
<nav epub:type="toc" id="toc"><h1>Table of Contents</h1><ol>${tocEntries}</ol></nav>
<nav epub:type="landmarks" id="landmarks"><h2>Landmarks</h2><ol>
<li><a epub:type="bodymatter" href="chapter1.xhtml">Start of content</a></li>
<li><a epub:type="toc" href="nav.xhtml">Table of contents</a></li>
</ol></nav>
</body>
</html>`;
}

function opfDocument(): string {
  const manifest = CHAPTERS.map(
    (c) => `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`,
  ).join('\n    ');
  const spine = CHAPTERS.map((c) => `<itemref idref="${c.id}"/>`).join('\n    ');
  const meta = SCREEN_READER_FIXTURE_META;
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${meta.identifier}</dc:identifier>
    <dc:title>${escapeXml(meta.title)}</dc:title>
    <dc:language>${meta.language}</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta name="cover" content="diagram"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="diagram" href="diagram.svg" media-type="image/svg+xml"/>
    ${manifest}
  </manifest>
  <spine>
    ${spine}
  </spine>
</package>`;
}

function buildFiles(): ZipFile[] {
  const files: ZipFile[] = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), method: 0 },
    {
      name: 'META-INF/container.xml',
      data: Buffer.from(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      method: 8,
    },
    { name: 'content.opf', data: Buffer.from(opfDocument()), method: 8 },
    { name: 'nav.xhtml', data: Buffer.from(navDocument()), method: 8 },
    { name: 'diagram.svg', data: Buffer.from(DIAGRAM_SVG), method: 8 },
  ];
  for (const chapter of CHAPTERS) {
    files.push({
      name: chapter.href,
      data: Buffer.from(chapterDocument(chapter)),
      method: 8,
    });
  }
  return files;
}

/**
 * Build the deterministic screen-reader acceptance fixture EPUB as a Node
 * Buffer. The output is byte-identical across runs and platforms.
 */
export function buildScreenReaderEpub(): Buffer {
  return packZip(buildFiles());
}
