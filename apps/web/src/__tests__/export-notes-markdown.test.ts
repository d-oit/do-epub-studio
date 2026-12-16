import { describe, it, expect } from 'vitest';
import {
  parseNotesMarkdown,
  NOTES_MAX_TOTAL_CHARS,
  type NotesParseResult,
} from '../features/reader/lib/export-notes-markdown';
import { NOTES_FORMAT_VERSION } from '../features/reader/lib/notes-types';
import { defined } from './helpers';

function header(title = 'My Book') {
  return [
    `# ${title} - Exported Notes`,
    '',
    '<!-- format: do-epub-studio-notes v1 -->',
    '<!-- exportedAt: 2026-06-24T00:00:00.000Z -->',
    '<!-- bookId: book-1 -->',
    '',
  ].join('\n');
}

function expectOk(result: NotesParseResult): Extract<NotesParseResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
  return result;
}

describe('parseNotesMarkdown', () => {
  it('rejects unrecognized format with invalid_format', async () => {
    const result = await parseNotesMarkdown('# Random markdown\nJust text.');
    expect(result).toEqual({ ok: false, reason: 'invalid_format' });
  });

  it('rejects wrong version with unsupported_version', async () => {
    const md = ['# Book - Exported Notes', '', '<!-- format: do-epub-studio-notes v2 -->', ''].join(
      '\n',
    );
    const result = await parseNotesMarkdown(md);
    expect(result).toEqual({ ok: false, reason: 'unsupported_version' });
  });

  it('rejects empty input', async () => {
    expect(await parseNotesMarkdown('')).toEqual({ ok: false, reason: 'empty' });
    expect(await parseNotesMarkdown('   \n  ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects oversized documents before matching', async () => {
    const md = `${header()}${'x'.repeat(NOTES_MAX_TOTAL_CHARS + 1)}`;
    const result = await parseNotesMarkdown(md);
    expect(result).toEqual({ ok: false, reason: 'too_large' });
  });

  it('parses header metadata', async () => {
    const r = expectOk(await parseNotesMarkdown(header('Test Book')));
    expect(r.export.format).toBe('do-epub-studio-notes');
    expect(r.export.version).toBe(NOTES_FORMAT_VERSION);
    expect(r.export.bookTitle).toBe('Test Book');
    expect(r.export.bookId).toBe('book-1');
    expect(r.export.exportedAt).toBe('2026-06-24T00:00:00.000Z');
    expect(r.export.bookIdentity).toBeNull();
    expect(r.report.records).toBe(0);
  });

  it('parses the portable book identity', async () => {
    const md = [
      '# Book - Exported Notes',
      '',
      '<!-- format: do-epub-studio-notes v1 -->',
      '<!-- bookIdentity: 123e4567-e89b-12d3-a456-426614174000 -->',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.bookIdentity).toBe('123e4567-e89b-12d3-a456-426614174000');
    expect(r.export.bookId).toBeNull();
  });

  it('parses a valid export whose header sits beyond 512 document characters (issue #1619)', async () => {
    // The issue probe: a document that is longer than 512 chars overall but
    // whose format header is well-formed at the top must still parse. The old
    // whole-document matchBounded(MAX_HEADER=512) rejected it at 513.
    const md = [
      '# Long Book - Exported Notes',
      '',
      '<!-- format: do-epub-studio-notes v1 -->',
      '<!-- exportedAt: 2026-06-24T00:00:00.000Z -->',
      '',
      '## Comments',
      '',
      `- ${'a very long comment body. '.repeat(40)}`,
      '',
    ].join('\n');
    expect(md.length).toBeGreaterThan(513);
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(1);
  });

  it('ignores a format comment embedded in body text (misleading body header)', async () => {
    const md = [
      header(),
      '## Comments',
      '',
      '- Real comment',
      '',
      '## Notes',
      '<!-- format: do-epub-studio-notes v2 -->',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    // The v2 comment sits after the first `## ` section — body text, not
    // metadata. The document still parses as v1.
    expect(r.export.annotations).toHaveLength(1);
  });

  it('rejects when the format comment appears too deep in the header region', async () => {
    const lines = ['# Book - Exported Notes', ''];
    for (let i = 0; i < 20; i++) lines.push(`<!-- filler ${i} -->`);
    lines.push('<!-- format: do-epub-studio-notes v1 -->');
    const result = await parseNotesMarkdown(lines.join('\n'));
    expect(result).toEqual({ ok: false, reason: 'invalid_format' });
  });

  it('counts oversized record lines separately', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      `- "${'x'.repeat(5000)}"`,
      '- "valid highlight" [epubcfi(/6/4!/4/2/1:0)] (#ff0000)',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.report.oversizedLines).toBe(1);
    expect(r.report.records).toBe(1);
    expect(r.export.annotations).toHaveLength(1);
  });

  it('counts malformed record lines separately', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- [epubcfi(/6/4!/4/2/1:0)]',
      '- "valid" [epubcfi(/6/4)]',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.report.malformed).toBe(1);
    expect(r.report.records).toBe(1);
  });

  it('assigns stable deterministic import ids across re-parses', async () => {
    const md = [
      header(),
      '## Comments',
      '',
      '- Great point! [epubcfi(/6/4!/4/2/3:0)] — "quoted text"',
      '',
    ].join('\n');
    const first = expectOk(await parseNotesMarkdown(md));
    const second = expectOk(await parseNotesMarkdown(md));
    expect(first.export.annotations[0]?.id).toBe(second.export.annotations[0]?.id);
    expect(first.export.annotations[0]?.id).toMatch(/^imported-c-/);
  });

  it('assigns different ids to identical quotes in different chapters', async () => {
    const md = [
      header(),
      '## Comments',
      '',
      '- First [epubcfi(/6/4!/4/2/1:0)] — "same quote"',
      '- Second [epubcfi(/6/4!/4/9/2:0)] — "same quote"',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(2);
    expect(r.export.annotations[0]?.id).not.toBe(r.export.annotations[1]?.id);
  });

  it('assigns different ids to highlights with different notes', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- "same text" [epubcfi(/6/4!/4/2/1:0)] (#ff0000) — first note',
      '- "same text" [epubcfi(/6/4!/4/2/1:0)] (#ff0000) — second note',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(2);
    expect(r.export.annotations[0]?.id).not.toBe(r.export.annotations[1]?.id);
  });

  it('parses highlights with CFI locator and color', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- "highlighted text" [epubcfi(/6/4!/4/2/1:0)] (#ff0000)',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(1);
    const h = defined(r.export.annotations[0]);
    expect(h.type).toBe('highlight');
    if (h.type === 'highlight') {
      expect(h.selectedText).toBe('highlighted text');
      expect(h.color).toBe('#ff0000');
      expect(h.note).toBeNull();
      expect(h.locator).not.toBeNull();
      const loc =
        h.locator ??
        (() => {
          throw new Error('expected locator');
        })();
      expect(loc.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');
    }
  });

  it('parses highlight with note after em-dash', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- "Some text" [epubcfi(/6/4!/4/2/1:0)] (#00ff00) — This is my note',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    const h = defined(r.export.annotations[0]);
    if (h.type === 'highlight') {
      expect(h.selectedText).toBe('Some text');
      expect(h.color).toBe('#00ff00');
      expect(h.note).toBe('This is my note');
    }
  });

  it('parses highlight with chapter reference', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- "text" [epubcfi(/6/4!/4/2/1:0)] (ch1.xhtml) (#ffeb3b)',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    const h = defined(r.export.annotations[0]);
    if (h.type === 'highlight') {
      expect(h.locator).not.toBeNull();
      const loc =
        h.locator ??
        (() => {
          throw new Error('expected locator');
        })();
      expect(loc.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');
      expect(loc.chapterRef).toBe('ch1.xhtml');
    }
  });

  it('parses bookmarks with CFI and label', async () => {
    const md = [
      header(),
      '## Bookmarks',
      '',
      '- Bookmarked text [epubcfi(/6/4!/4/10/2:0)] (ch2.xhtml) — My bookmark',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(1);
    const b = defined(r.export.annotations[0]);
    expect(b.type).toBe('bookmark');
    if (b.type === 'bookmark') {
      expect(b.locator.selectedText).toBe('Bookmarked text');
      expect(b.label).toBe('My bookmark');
      expect(b.locator.cfi).toBe('epubcfi(/6/4!/4/10/2:0)');
      expect(b.locator.chapterRef).toBe('ch2.xhtml');
    }
  });

  it('parses bookmarks without label', async () => {
    const md = [header(), '## Bookmarks', '', '- Some bookmark text', ''].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    const b = defined(r.export.annotations[0]);
    if (b.type === 'bookmark') {
      expect(b.locator.selectedText).toBe('Some bookmark text');
      expect(b.label).toBeNull();
    }
  });

  it('parses comments', async () => {
    const md = [
      header(),
      '## Comments',
      '',
      '- Great point! [epubcfi(/6/4!/4/2/3:0)] — "quoted text"',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(1);
    const c = defined(r.export.annotations[0]);
    expect(c.type).toBe('comment');
    if (c.type === 'comment') {
      expect(c.body).toBe('Great point!');
      expect(c.selectedText).toBe('quoted text');
      expect(c.locator).not.toBeNull();
      const loc =
        c.locator ??
        (() => {
          throw new Error('expected locator');
        })();
      expect(loc.cfi).toBe('epubcfi(/6/4!/4/2/3:0)');
      expect(c.status).toBe('open');
      expect(c.visibility).toBe('shared');
    }
  });

  it('parses comments without quote', async () => {
    const md = [header(), '## Comments', '', '- Just a comment body', ''].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    const c = defined(r.export.annotations[0]);
    if (c.type === 'comment') {
      expect(c.body).toBe('Just a comment body');
      expect(c.selectedText).toBeNull();
    }
  });

  it('parses multiple sections together', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- "highlighted" [epubcfi(/6/4!/4/2/1:0)] (#ff0000)',
      '',
      '## Bookmarks',
      '',
      '- bookmarked text [epubcfi(/6/4!/4/10/2:0)]',
      '',
      '## Comments',
      '',
      '- A comment body',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(3);
    expect(r.export.annotations.filter((a) => a.type === 'highlight')).toHaveLength(1);
    expect(r.export.annotations.filter((a) => a.type === 'bookmark')).toHaveLength(1);
    expect(r.export.annotations.filter((a) => a.type === 'comment')).toHaveLength(1);
  });

  it('skips lines not starting with dash', async () => {
    const md = [header(), '## Highlights', '', 'not a highlight line', ''].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(0);
  });

  it('defaults bookTitle when title missing', async () => {
    const md = ['<!-- format: do-epub-studio-notes v1 -->', ''].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.bookTitle).toBe('Imported Book');
  });

  it('defaults bookId to null when missing', async () => {
    const md = [
      '# Title - Exported Notes',
      '',
      '<!-- format: do-epub-studio-notes v1 -->',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.bookId).toBeNull();
  });

  it('falls back to default color when no color specified', async () => {
    const md = [header(), '## Highlights', '', '- "Some text" [epubcfi(/6/4!/4/2/1:0)]', ''].join(
      '\n',
    );
    const r = expectOk(await parseNotesMarkdown(md));
    const h = defined(r.export.annotations[0]);
    if (h.type === 'highlight') {
      expect(h.color).toBe('#ffeb3b');
    }
  });

  it('ignores lines outside of known sections', async () => {
    const md = [
      header(),
      '## Highlights',
      '',
      '- "valid highlight" [epubcfi(/6/4!/4/2/1:0)] (#ff0000)',
      '',
      '## Some Other Section',
      '',
      '- "ignored highlight"',
      '',
    ].join('\n');
    const r = expectOk(await parseNotesMarkdown(md));
    expect(r.export.annotations).toHaveLength(1);
  });

  it('rejects when format header missing entirely', async () => {
    const md = '# Just a title\n\nSome content.\n';
    expect(await parseNotesMarkdown(md)).toEqual({ ok: false, reason: 'invalid_format' });
  });
});
