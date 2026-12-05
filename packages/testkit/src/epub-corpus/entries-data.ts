/**
 * Per-fixture specs for the #1483 corpus; security payload markup lives in
 * `./security-fixture-bodies`. Kept separate from the generator switch in
 * `entries.ts` so every file stays under the repo's 500-LOC cap.
 */
import { chapterBody, xhtmlDoc, type EpubSpec } from './generate';
import { generateMinimalTtf, generatePng, generateSilentMp3 } from './resources';

/** Standard three-chapter book spec used by most fixtures. */
export function standardSpec(
  overrides: Omit<Partial<EpubSpec>, 'title'> & { title: string },
): EpubSpec {
  const version = overrides.version ?? '3.0';
  return {
    version,
    language: 'en',
    chapters: [1, 2, 3].map((i) => ({
      href: `chapter${i}.xhtml`,
      title: `Chapter ${i}`,
      body: xhtmlDoc(
        `<h1>Chapter ${i}</h1>\n${chapterBody(i * 7 + 1)}`,
        '<title>Chapter</title>',
        version,
      ),
    })),
    ...overrides,
  };
}

export function specWithBody(
  body: string,
  overrides: Omit<Partial<EpubSpec>, 'title'> & { title: string },
  chapterProperties?: string,
): EpubSpec {
  const version = overrides.version ?? '3.0';
  return {
    version,
    language: 'en',
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        body: xhtmlDoc(body, '<title>Chapter</title>', version),
        ...(chapterProperties ? { properties: chapterProperties } : {}),
      },
    ],
    ...overrides,
  };
}

const MEDIA_OVERLAY_SMIL = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0">
  <body>
    <seq id="overlay1" epub:type="media-overlay" epub:textref="../chapter1.xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
      <par><text src="../chapter1.xhtml#p1"/><audio src="audio.mp3"/></par>
      <par><text src="../chapter1.xhtml#p2"/><audio src="audio.mp3"/></par>
    </seq>
  </body>
</smil>`;

export const ENCRYPTION_XML = `<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData Type="http://www.w3.org/2001/04/xmlenc#Element">
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <enc:CipherData>
      <enc:CipherReference URI="OEBPS/chapter1.xhtml"/>
    </enc:CipherData>
  </enc:EncryptedData>
</encryption>`;

const PNG_1PX = generatePng(1);
const TTF_CORPUS = generateMinimalTtf();
const MP3_CLIP = generateSilentMp3();

function bigHugeAttr(seed: number): string {
  let s = seed >>> 0;
  let out = '';
  for (let i = 0; i < 4096; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    const n = s % 62;
    out += String.fromCharCode(n < 10 ? 48 + n : n < 36 ? 97 + n - 10 : 65 + n - 36);
  }
  return out;
}

export function malformedBody(): string {
  return [
    '<custom-widget type="banner">Non-standard custom element</custom-widget>',
    '<marquee>Scrolling text</marquee>',
    '<div><span><em>Deeply nested but well-formed</em></span></div>',
    `<p data-huge="${bigHugeAttr(0x5eed)}">Text with a huge attribute</p>`,
    '<p>Unicode: \u200b zero-width space \ufeFF BOM \u2028 line sep \u2029 para sep</p>',
    '<p>Entities: &lt; &gt; &amp; &#x1F600;</p>',
    '<p>Non-standard elements and attributes are retained as inert markup</p>',
  ].join('\n');
}

export function rtlVerticalSpec(): EpubSpec {
  const style = '.vertical{writing-mode:vertical-rl;height:8rem}';
  const body =
    '<p class="vertical" lang="ja">縦書きのテスト。</p>\n' + '<p dir="rtl" lang="ar">نص تجريبي</p>';
  return {
    version: '3.0',
    title: 'RTL Vertical',
    language: 'ar',
    direction: 'rtl',
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        body: xhtmlDoc(
          `<h1>RTL Vertical</h1>\n${body}`,
          `<title>Chapter</title><style>${style}</style>`,
        ),
      },
    ],
  };
}

export function svgContentSpec(): EpubSpec {
  const inlineSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" role="img" aria-labelledby="t">' +
    '<title id="t">A blue circle</title><circle cx="20" cy="20" r="12" fill="blue"/></svg>';
  const body = `<h1>SVG Content</h1>\n<p>Inline: ${inlineSvg}</p>\n<p>Referenced: <img src="vector.svg" alt="A vector"/></p>\n<p>Raster: <img src="pixel.png" alt="A pixel"/></p>`;
  return {
    version: '3.0',
    title: 'SVG Content',
    language: 'en',
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        properties: 'svg',
        body: xhtmlDoc(body, '<title>Chapter</title>'),
      },
    ],
    items: [
      {
        id: 'vector-svg',
        href: 'vector.svg',
        mediaType: 'image/svg+xml',
        data: new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="green"/></svg>',
        ),
      },
      { id: 'pixel-png', href: 'pixel.png', mediaType: 'image/png', data: PNG_1PX },
    ],
  };
}

export function fontSpec(): EpubSpec {
  const style =
    '@font-face{font-family:"Corpus Sans";src:url(fonts/corpus.ttf) format("truetype")} body{font-family:"Corpus Sans"}';
  const body = '<p>Font specimen: The quick brown fox.</p>';
  return {
    version: '3.0',
    title: 'Embedded Font',
    language: 'en',
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        body: xhtmlDoc(body, `<title>Chapter</title><style>${style}</style>`),
      },
    ],
    items: [
      { id: 'corpus-font', href: 'fonts/corpus.ttf', mediaType: 'font/ttf', data: TTF_CORPUS },
    ],
  };
}

export function remoteResourcesSpec(): EpubSpec {
  const body =
    '<p>Remote references:</p>\n' +
    '<img src="https://invalid.example/never-request.png" alt="remote raster"/>' +
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://invalid.example/vector.svg"/></svg>';
  return {
    version: '3.0',
    title: 'Remote Resources',
    language: 'en',
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        properties: 'remote-resources svg',
        body: xhtmlDoc(body, '<title>Chapter</title>'),
      },
    ],
  };
}

export function mediaOverlaySpec(): EpubSpec {
  const body = '<p id="p1">First overlay paragraph.</p>\n<p id="p2">Second overlay paragraph.</p>';
  return {
    version: '3.0',
    title: 'Media Overlay',
    language: 'en',
    metadataExtras: [
      '    <meta property="media:duration">0:00:02</meta>',
      '    <meta property="media:duration" refines="#overlay-smil">0:00:02</meta>',
    ],
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        mediaOverlay: 'overlay-smil',
        body: xhtmlDoc(body, '<title>Chapter</title>'),
      },
    ],
    items: [
      {
        id: 'overlay-smil',
        href: 'media/overlay.smil',
        mediaType: 'application/smil+xml',
        data: new TextEncoder().encode(MEDIA_OVERLAY_SMIL),
      },
      {
        id: 'audio-mp3',
        href: 'media/audio.mp3',
        mediaType: 'audio/mpeg',
        data: MP3_CLIP,
        method: 0,
      },
    ],
  };
}

export function annotationsSpec(): EpubSpec {
  const spans = [1, 2, 3]
    .map(
      (i) =>
        `<span id="marker-${i}" data-cfi="/4/${i * 2 + 2}" data-range-start="${i * 100}" data-range-end="${i * 100 + 40}" data-highlight-id="hl-${i}">Annotated passage ${i}.</span>`,
    )
    .join(' ');
  return {
    version: '3.0',
    title: 'Annotations',
    language: 'en',
    chapters: [
      {
        href: 'chapter1.xhtml',
        title: 'Chapter 1',
        body: xhtmlDoc(`<p>${spans}</p>`, '<title>Chapter</title>'),
      },
    ],
  };
}

export function fixedLayoutSpec(): EpubSpec {
  return {
    version: '3.0',
    title: 'Fixed Layout',
    language: 'en',
    metadataExtras: [
      '    <meta property="rendition:layout">pre-paginated</meta>',
      '    <meta property="rendition:viewport">width=1200, height=1600</meta>',
    ],
    chapters: [1, 2].map((i) => ({
      href: `chapter${i}.xhtml`,
      title: `Chapter ${i}`,
      body: xhtmlDoc(
        `<h1>Fixed ${i}</h1>\n${chapterBody(i + 4)}`,
        '<title>Chapter</title><meta name="viewport" content="width=1200,height=1600"/>',
      ),
    })),
    spineProperties: {
      ch1: 'rendition:layout-pre-paginated',
      ch2: 'rendition:layout-pre-paginated',
    },
  };
}
