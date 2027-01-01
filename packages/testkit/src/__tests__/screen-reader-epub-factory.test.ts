import { describe, it, expect } from 'vitest';
import type { Buffer } from 'node:buffer';
import { inflateRawSync } from 'node:zlib';
import {
  buildScreenReaderEpub,
  SCREEN_READER_FIXTURE_ID,
  SCREEN_READER_FIXTURE_META,
} from '../screen-reader-epub-factory';

/**
 * Structural verification of the deterministic screen-reader acceptance
 * fixture (issue #1650, GOAP-1017). Guarantees the fixture is a valid,
 * parseable EPUB archive whose content exercises every structural feature
 * the manual NVDA/VoiceOver session depends on. This test verifies fixture
 * structure only — it is not a substitute for the manual AT session.
 */

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) return entries;

  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const numEntries = buf.readUInt16LE(eocdPos + 10);
  let pos = cdOffset;
  for (let i = 0; i < numEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const fnLen = buf.readUInt16LE(pos + 28);
    const extLen = buf.readUInt16LE(pos + 30);
    const fn = buf.subarray(pos + 46, pos + 46 + fnLen).toString('utf-8');
    const localOffset = buf.readUInt32LE(pos + 42);
    const lfhNameLen = buf.readUInt16LE(localOffset + 26);
    const lfhExtLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtLen;
    const compSize = buf.readUInt32LE(localOffset + 18);
    const compMethod = buf.readUInt16LE(localOffset + 8);
    let data = buf.subarray(dataStart, dataStart + compSize);
    if (compMethod === 8) data = inflateRawSync(data);
    entries.set(fn, data);
    pos += 46 + fnLen + extLen;
  }
  return entries;
}

describe('screen-reader epub factory', () => {
  it('produces a valid EPUB archive with all expected entries', () => {
    const buf = buildScreenReaderEpub();
    const entries = readZipEntries(buf);

    expect(entries.get('mimetype')?.toString('utf8')).toBe('application/epub+zip');
    expect(entries.has('META-INF/container.xml')).toBe(true);
    expect(entries.has('content.opf')).toBe(true);
    expect(entries.has('nav.xhtml')).toBe(true);
    expect(entries.has('diagram.svg')).toBe(true);
    expect(entries.has('chapter1.xhtml')).toBe(true);
    expect(entries.has('chapter2.xhtml')).toBe(true);
    expect(entries.has('chapter3.xhtml')).toBe(true);
  });

  it('declares correct package metadata', () => {
    const opf = readZipEntries(buildScreenReaderEpub()).get('content.opf')?.toString('utf8') ?? '';

    expect(opf).toContain(
      `<dc:identifier id="book-id">${SCREEN_READER_FIXTURE_META.identifier}</dc:identifier>`,
    );
    expect(opf).toContain(`<dc:title>${SCREEN_READER_FIXTURE_META.title}</dc:title>`);
    expect(opf).toContain(`<dc:language>${SCREEN_READER_FIXTURE_META.language}</dc:language>`);
    expect(opf).toContain('version="3.0"');
  });

  it('includes all three spine chapters in the OPF', () => {
    const opf = readZipEntries(buildScreenReaderEpub()).get('content.opf')?.toString('utf8') ?? '';

    expect(opf).toContain('<itemref idref="c1"/>');
    expect(opf).toContain('<itemref idref="c2"/>');
    expect(opf).toContain('<itemref idref="c3"/>');
  });

  it('nav document has TOC and landmarks navs', () => {
    const nav = readZipEntries(buildScreenReaderEpub()).get('nav.xhtml')?.toString('utf8') ?? '';

    expect(nav).toContain('epub:type="toc"');
    expect(nav).toContain('epub:type="landmarks"');
    expect(nav).toContain('epub:type="bodymatter"');
    expect(nav).toContain('chapter1.xhtml');
    expect(nav).toContain('chapter2.xhtml');
    expect(nav).toContain('chapter3.xhtml');
  });

  it('chapter 1 has correct heading hierarchy without skipped levels', () => {
    const html =
      readZipEntries(buildScreenReaderEpub()).get('chapter1.xhtml')?.toString('utf8') ?? '';

    // h1 -> h2 -> h3 -> h2: no skipped levels
    const h1Index = html.indexOf('<h1');
    const h2Index = html.indexOf('<h2');
    const h3Index = html.indexOf('<h3');

    expect(h1Index).toBeGreaterThan(-1);
    expect(h2Index).toBeGreaterThan(h1Index);
    expect(h3Index).toBeGreaterThan(h2Index);

    // Exactly one h1 per chapter
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it('chapter 1 has unordered list and in-content links', () => {
    const html =
      readZipEntries(buildScreenReaderEpub()).get('chapter1.xhtml')?.toString('utf8') ?? '';

    expect(html).toContain('<ul>');
    expect(html).toContain('<li>');
    expect(html).toContain('<a href="chapter2.xhtml">');
    expect(html).toContain('<a href="#ch1-title">');
  });

  it('chapter 2 has a data table with caption and scoped headers', () => {
    const html =
      readZipEntries(buildScreenReaderEpub()).get('chapter2.xhtml')?.toString('utf8') ?? '';

    expect(html).toContain('<table>');
    expect(html).toContain('<caption>');
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toContain('<thead>');
    expect(html).toContain('<tbody>');
  });

  it('chapter 2 has language changes marked with lang attributes', () => {
    const html =
      readZipEntries(buildScreenReaderEpub()).get('chapter2.xhtml')?.toString('utf8') ?? '';

    expect(html).toContain('lang="fr"');
    expect(html).toContain('lang="de"');
  });

  it('chapter 2 has an ordered list', () => {
    const html =
      readZipEntries(buildScreenReaderEpub()).get('chapter2.xhtml')?.toString('utf8') ?? '';

    expect(html).toContain('<ol>');
  });

  it('chapter 3 has an informative image with alt text', () => {
    const html =
      readZipEntries(buildScreenReaderEpub()).get('chapter3.xhtml')?.toString('utf8') ?? '';

    expect(html).toContain('<img');
    expect(html).toContain('alt="');
    expect(html).toContain('diagram.svg');
  });

  it('every chapter declares lang="en" on the html element', () => {
    const entries = readZipEntries(buildScreenReaderEpub());
    for (const href of ['chapter1.xhtml', 'chapter2.xhtml', 'chapter3.xhtml']) {
      const html = entries.get(href)?.toString('utf8') ?? '';
      expect(html).toContain('<html xmlns="http://www.w3.org/1999/xhtml" lang="en">');
    }
  });

  it('every chapter has exactly one h1 and at least one h2', () => {
    const entries = readZipEntries(buildScreenReaderEpub());
    for (const href of ['chapter1.xhtml', 'chapter2.xhtml', 'chapter3.xhtml']) {
      const html = entries.get(href)?.toString('utf8') ?? '';
      expect(html.match(/<h1[\s>]/g), `${href} h1 count`).toHaveLength(1);
      expect((html.match(/<h2[\s>]/g) ?? []).length, `${href} h2 count`).toBeGreaterThanOrEqual(1);
    }
  });

  it('all in-content links point to existing targets', () => {
    const entries = readZipEntries(buildScreenReaderEpub());
    const hrefs = new Set([...entries.keys()]);
    const ids = new Set<string>();

    for (const href of ['chapter1.xhtml', 'chapter2.xhtml', 'chapter3.xhtml']) {
      const html = entries.get(href)?.toString('utf8') ?? '';
      for (const match of html.matchAll(/id="([^"]+)"/g)) {
        const id = match[1];
        if (id) ids.add(id);
      }
    }

    for (const href of ['chapter1.xhtml', 'chapter2.xhtml', 'chapter3.xhtml']) {
      const html = entries.get(href)?.toString('utf8') ?? '';
      for (const match of html.matchAll(/<a href="([^"]+)"/g)) {
        const target = match[1];
        if (!target) continue;
        if (target.startsWith('#')) {
          expect(ids.has(target.slice(1)), `fragment ${target} resolves`).toBe(true);
        } else if (target.includes('#')) {
          const parts = target.split('#');
          const file = parts[0] ?? '';
          const frag = parts[1] ?? '';
          expect(hrefs.has(file), `file ${file} exists`).toBe(true);
          expect(ids.has(frag), `fragment ${frag} resolves`).toBe(true);
        } else {
          expect(hrefs.has(target), `file ${target} exists`).toBe(true);
        }
      }
    }
  });

  it('is deterministic byte-for-byte', () => {
    const first = buildScreenReaderEpub();
    const second = buildScreenReaderEpub();
    expect(first.equals(second)).toBe(true);
  });

  it('exports consistent fixture metadata', () => {
    expect(SCREEN_READER_FIXTURE_META.id).toBe(SCREEN_READER_FIXTURE_ID);
    expect(SCREEN_READER_FIXTURE_META.chapterCount).toBe(3);
    expect(SCREEN_READER_FIXTURE_META.language).toBe('en');
  });
});
