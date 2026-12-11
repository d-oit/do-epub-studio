import { describe, expect, it } from 'vitest';
import {
  extractFootnoteFromDocument,
  extractFootnoteFromRawChapterHtml,
  footnoteHrefTarget,
  hasEpubTypeToken,
  hasRoleToken,
  isNoterefAnchor,
  MAX_FOOTNOTE_TEXT_LENGTH,
  resolveFootnoteTarget,
  sanitizeFootnoteContent,
  FOOTNOTE_EPUB_TYPES,
  FOOTNOTE_ROLES,
} from '../footnotes';

function docFrom(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('footnoteHrefTarget', () => {
  it('parses same-document fragments', () => {
    expect(footnoteHrefTarget('#fn1')).toEqual({ chapterHref: null, targetId: 'fn1' });
  });

  it('parses cross-chapter fragments', () => {
    expect(footnoteHrefTarget('ch5.xhtml#fn1')).toEqual({
      chapterHref: 'ch5.xhtml',
      targetId: 'fn1',
    });
  });

  it('rejects hrefs without a fragment and empty or over-long ids', () => {
    expect(footnoteHrefTarget('ch5.xhtml')).toBeNull();
    expect(footnoteHrefTarget('#')).toBeNull();
    expect(footnoteHrefTarget(`#${'a'.repeat(513)}`)).toBeNull();
  });
});

describe('role / epub:type tokens', () => {
  it('matches whitespace-separated role tokens', () => {
    const el = docFrom('<span role="footnote doc-footnote"></span>').body
      .firstElementChild as Element;
    expect(hasRoleToken(el, FOOTNOTE_ROLES.footnote)).toBe(true);
    expect(hasRoleToken(el, FOOTNOTE_ROLES.noteref)).toBe(false);
  });

  it('matches tokens separated by tab, LF, CR, or FF — not only spaces', () => {
    for (const sep of ['\t', '\n', '\r', '\f']) {
      const el = docFrom(`<span role="footnote${sep}doc-footnote"></span>`).body
        .firstElementChild as Element;
      expect(hasRoleToken(el, FOOTNOTE_ROLES.footnote)).toBe(true);
    }
  });

  it('ignores over-long role values', () => {
    const el = docFrom(`<span role="${'doc-footnote '.repeat(40)}"></span>`).body
      .firstElementChild as Element;
    expect(hasRoleToken(el, FOOTNOTE_ROLES.footnote)).toBe(false);
  });

  it('matches epub:type on raw elements', () => {
    const el = docFrom('<aside epub:type="footnote"></aside>').body.firstElementChild as Element;
    expect(hasEpubTypeToken(el, FOOTNOTE_EPUB_TYPES.footnote)).toBe(true);
    expect(hasEpubTypeToken(el, FOOTNOTE_EPUB_TYPES.noteref)).toBe(false);
  });
});

describe('isNoterefAnchor', () => {
  it('accepts role- and epub:type-marked anchors', () => {
    const roleDoc = docFrom('<a href="#fn1" role="doc-noteref">1</a>');
    expect(isNoterefAnchor(roleDoc.body.firstElementChild as Element)).toBe(true);
    const typeDoc = docFrom('<a href="#fn1" epub:type="noteref">1</a>');
    expect(isNoterefAnchor(typeDoc.body.firstElementChild as Element)).toBe(true);
  });

  it('rejects plain links and non-anchor elements', () => {
    const plain = docFrom('<a href="#fn1">1</a>').body.firstElementChild as Element;
    expect(isNoterefAnchor(plain)).toBe(false);
    const span = docFrom('<span role="doc-noteref">1</span>').body.firstElementChild as Element;
    expect(isNoterefAnchor(span)).toBe(false);
    const noHref = docFrom('<a role="doc-noteref">1</a>').body.firstElementChild as Element;
    expect(isNoterefAnchor(noHref)).toBe(false);
  });
});

describe('resolveFootnoteTarget', () => {
  const chapter = docFrom(`
    <article>
      <p>Text <a id="ref1" href="#fn1" role="doc-noteref">1</a></p>
      <aside id="fn1" epub:type="footnote"><p>A footnote.</p></aside>
      <p id="plain">Not a footnote.</p>
      <li id="fn2" role="doc-footnote">List note</li>
    </article>
  `);

  it('resolves aside targets by structure', () => {
    const el = resolveFootnoteTarget(chapter, '#fn1');
    expect(el?.id).toBe('fn1');
  });

  it('resolves role-marked targets without aside', () => {
    const el = resolveFootnoteTarget(chapter, '#fn2');
    expect(el?.id).toBe('fn2');
  });

  it('accepts a role-marked anchor pointing at a plain target', () => {
    const anchor = chapter.getElementById('ref1');
    const el = resolveFootnoteTarget(chapter, '#plain', anchor);
    expect(el?.id).toBe('plain');
  });

  it('rejects unmarked links to plain targets and unknown ids', () => {
    expect(resolveFootnoteTarget(chapter, '#plain')).toBeNull();
    expect(resolveFootnoteTarget(chapter, '#missing')).toBeNull();
  });
});

describe('extractFootnoteFromDocument', () => {
  it('sanitizes hostile footnote HTML from the live chapter DOM', () => {
    const doc = docFrom(`
      <aside id="fn1">
        <p onclick="steal()">Hello <em>note</em>
          <a href="javascript:alert(1)">bad</a>
          <a href="https://tracker.example/x">track</a>
          <style>.x{}</style>
        </p>
        <script>alert(2)</script>
      </aside>
    `);
    const result = extractFootnoteFromDocument(doc, '#fn1');
    expect(result).not.toBeNull();
    expect(result?.html).toContain('<em>note</em>');
    expect(result?.html).not.toContain('onclick');
    expect(result?.html).not.toContain('<script');
    expect(result?.html).not.toContain('<style');
    expect(result?.html).not.toContain('javascript:');
    // External https hrefs survive sanitization — identical to the chapter
    // pipeline, where the injected CSP meta backstops navigation. The popover
    // UI layer is responsible for intercepting link clicks (GOAP-1434).
    expect(result?.html).toContain('tracker.example');
    expect(result?.text).toBe('Hello note bad track');
  });

  it('returns null for non-footnote links so default navigation proceeds', () => {
    const doc = docFrom('<p id="a">text</p><a href="#a">go</a>');
    expect(extractFootnoteFromDocument(doc, '#a')).toBeNull();
  });
});

describe('extractFootnoteFromRawChapterHtml', () => {
  it('resolves epub:type-marked targets in raw cross-chapter HTML', () => {
    const raw = `<?xml version="1.0"?><!DOCTYPE html><html><body>
      <aside id="fn9" epub:type="footnote"><p>Cross-chapter <strong>note</strong>.</p></aside>
    </body></html>`;
    const result = extractFootnoteFromRawChapterHtml(raw, 'ch9.xhtml#fn9');
    expect(result).not.toBeNull();
    expect(result?.html).toContain('<strong>note</strong>');
    expect(result?.text).toBe('Cross-chapter note.');
  });

  it('sanitizes hostile raw input and rejects non-footnote targets', () => {
    const raw = `<html><body>
      <aside id="fn1"><img src="https://evil.example/pixel" alt="x"><p onmouseover="x()">t</p></aside>
      <p id="other">plain</p>
    </body></html>`;
    const result = extractFootnoteFromRawChapterHtml(raw, 'endnotes.xhtml#fn1');
    expect(result?.html).not.toContain('evil.example');
    expect(result?.html).not.toContain('onmouseover');
    expect(extractFootnoteFromRawChapterHtml(raw, 'endnotes.xhtml#other')).toBeNull();
  });
});

describe('sanitizeFootnoteContent', () => {
  it('caps the plain-text excerpt for announcements', () => {
    const long = 'x'.repeat(MAX_FOOTNOTE_TEXT_LENGTH + 500);
    const result = sanitizeFootnoteContent(`<aside id="f"><p>${long}</p></aside>`);
    expect(result?.text.length).toBe(MAX_FOOTNOTE_TEXT_LENGTH);
  });

  it('drops the SVG <title> element from footnote fragments', () => {
    const result = sanitizeFootnoteContent(
      '<aside id="f"><svg><title>tooltip</title><text>icon</text></svg></aside>',
    );
    expect(result?.html).not.toContain('<title');
    expect(result?.html).toContain('icon');
  });

  it('fails closed on over-length or text-free fragments', () => {
    expect(sanitizeFootnoteContent(`<p>${'x'.repeat(70_000)}</p>`)).toBeNull();
    expect(sanitizeFootnoteContent('<aside id="f"><span>   </span></aside>')).toBeNull();
    expect(sanitizeFootnoteContent('')).toBeNull();
  });
});
