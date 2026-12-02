import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { buildEpubFromSpec, chapterBody } from './generate';
import { generateCorpusEntry } from './entries';
import { generateMinimalTtf, generatePng, generateSilentMp3, generateWav } from './resources';
import { CORPUS_ENTRY_IDS } from './manifest';

describe('corpus generators', () => {
  it('produces deterministic archives for every manifest id', () => {
    for (const id of CORPUS_ENTRY_IDS) {
      const a = generateCorpusEntry(id);
      const b = generateCorpusEntry(id);
      expect(Buffer.from(a).equals(Buffer.from(b)), id).toBe(true);
    }
  }, 30_000);

  it('builds a spec archive with mimetype first and readable OPF', () => {
    const zip = buildEpubFromSpec({
      version: '3.0',
      title: 'T',
      language: 'en',
      chapters: [
        { href: 'chapter1.xhtml', title: 'C', body: '<html><body><p>x</p></body></html>' },
      ],
    });
    const entries = unzipSync(zip);
    expect(entries['mimetype']).toBeDefined();
    const opfBytes = entries['OEBPS/content.opf'];
    expect(opfBytes).toBeDefined();
    const opf = strFromU8(opfBytes ?? new Uint8Array());
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain('<dc:title>T</dc:title>');
    expect(entries['OEBPS/nav.xhtml']).toBeDefined();
    expect(opf).toContain('properties="nav"');
    expect(opf).toContain('<meta property="dcterms:modified">2024-01-01T00:00:00Z</meta>');
    expect(opf).toBeTruthy();
  });
  it('supports deliberate missing and reordered mimetype fixtures', () => {
    const spec = {
      version: '3.0' as const,
      title: 'T',
      language: 'en',
      chapters: [
        { href: 'chapter1.xhtml', title: 'C', body: '<html><body><p>x</p></body></html>' },
      ],
    };
    const missing = unzipSync(buildEpubFromSpec(spec, { includeMimetype: false }));
    expect(missing.mimetype).toBeUndefined();
    expect(missing['OEBPS/chapter1.xhtml']).toBeDefined();

    const reordered = unzipSync(buildEpubFromSpec(spec, { mimetypeFirst: false }));
    expect(Object.keys(reordered).slice(0, 2)).toEqual(['META-INF/container.xml', 'mimetype']);
  });

  it('uses the EPUB 2 XHTML doctype', () => {
    const files = unzipSync(generateCorpusEntry('epub2-ncx'));
    const chapter = strFromU8(files['OEBPS/chapter1.xhtml'] ?? new Uint8Array());
    expect(chapter).toContain(
      '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">',
    );
  });

  it('writes media-overlay references relative to the SMIL document', () => {
    const files = unzipSync(generateCorpusEntry('media-overlay'));
    const opf = strFromU8(files['OEBPS/content.opf'] ?? new Uint8Array());
    const smil = strFromU8(files['OEBPS/media/overlay.smil'] ?? new Uint8Array());
    expect(opf).toContain(
      '<item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml" media-overlay="overlay-smil"/>',
    );
    expect(opf).toContain('<itemref idref="ch1"/>');
    expect(files['OEBPS/media/audio.mp3']).toBeDefined();
    expect(smil).toContain('epub:textref="../chapter1.xhtml"');
    expect(smil).toContain('<text src="../chapter1.xhtml#p1"/><audio src="audio.mp3"/>');
  });

  it('generates seeded chapter bodies that are bounded in size', () => {
    const body = chapterBody(42, 3);
    expect(body.length).toBeGreaterThan(100);
    expect(body.length).toBeLessThan(5000);
    expect(chapterBody(42, 3)).toBe(body);
  });

  it('synthesizes well-formed PNG/TTF/WAV/MP3 resources', () => {
    const png = generatePng(1);
    expect(png.subarray(0, 8)).toEqual(
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const ttf = generateMinimalTtf();
    // SFNT version tag at offset 0; table count at offset 4.
    expect(ttf.subarray(0, 4)).toEqual(Uint8Array.from([0, 1, 0, 0]));
    expect(((ttf[4] ?? 0) << 8) | (ttf[5] ?? 0)).toBe(9); // number of tables
    const wav = generateWav(200);
    expect(strFromU8(wav.subarray(0, 4))).toBe('RIFF');
    expect(strFromU8(wav.subarray(8, 12))).toBe('WAVE');
    const mp3 = generateSilentMp3();
    expect(mp3).toHaveLength(417 * 38);
    expect(mp3.subarray(0, 4)).toEqual(Uint8Array.from([0xff, 0xfb, 0x90, 0x64]));
  });
});
