import { describe, expect, it } from 'vitest';
import { applySuggestion, resolveFeedbackTarget } from '../feedback-locator';

const CHAPTER_HTML =
  '<p>The quick brown fox jumps over the lazy dog.</p>' + '<p>Hello <em>cruel</em> world!</p>';

const PLAIN = 'The quick brown fox jumps over the lazy dog.Hello cruel world!';

describe('resolveFeedbackTarget', () => {
  it('matches selected text exactly', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, { selectedText: 'brown fox' });
    expect(target.status).toBe('exact');
    if (target.status === 'exact') {
      expect(target.matchText).toBe('brown fox');
      expect(PLAIN.slice(target.start, target.end)).toBe('brown fox');
    }
  });

  it('uses prefix context to disambiguate duplicate occurrences without replacing context', () => {
    const html = '<p>She came home.</p><p>She left home.</p>';
    const target = resolveFeedbackTarget(html, {
      selectedText: 'home',
      prefix: 'left ',
    });
    expect(target.status).toBe('exact');
    if (target.status === 'exact') {
      expect(target.matchText).toBe('home');
      expect(applySuggestion(html, target, 'away')).toBe(
        '<p>She came home.</p><p>She left away.</p>',
      );
    }
  });
  it('uses CFI to select the matching duplicate quote', () => {
    const html = '<p>same</p><p>same</p>';
    const target = resolveFeedbackTarget(html, {
      selectedText: 'same',
      cfi: 'epubcfi(/6/4[chapter]!/4/4/1:0)',
    });
    expect(target.status).toBe('exact');
    if (target.status === 'exact') {
      expect(target.start).toBe(4);
      expect(target.matchText).toBe('same');
    }
  });

  it('leaves repeated quotes unresolved without unique context or CFI', () => {
    const target = resolveFeedbackTarget('<p>same</p><p>same</p>', {
      selectedText: 'same',
    });
    expect(target.status).toBe('unresolvable');
  });

  it('uses suffix context to disambiguate without including it in the replacement', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, {
      selectedText: 'the',
      suffix: ' lazy',
    });
    expect(target.status).toBe('exact');
    if (target.status === 'exact') {
      expect(target.matchText).toBe('the');
    }
  });

  it('matches within 2 edits when no exact match exists', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, { selectedText: 'qick' });
    expect(target.status).toBe('fuzzy');
    if (target.status === 'fuzzy') {
      expect(target.matchText).toBe('quick');
    }
  });
  it('matches a leading deletion when the CFI anchors the quote start', () => {
    const target = resolveFeedbackTarget('<p>he quick brown fox jumps</p>', {
      selectedText: 'The quick brown fox jumps',
      cfi: 'epubcfi(/6/4[chapter]!/4/2/1:0)',
    });
    expect(target.status).toBe('fuzzy');
    if (target.status === 'fuzzy') {
      expect(target.start).toBe(0);
      expect(target.matchText).toBe('he quick brown fox jumps');
    }
  });

  it('falls back to the whole chapter when matching fails', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, {
      selectedText: 'this phrase is nowhere in the chapter',
    });
    expect(target.status).toBe('chapter-fallback');
    if (target.status === 'chapter-fallback') {
      expect(target.start).toBe(0);
      expect(target.matchText).toContain('The quick brown fox');
    }
  });

  it('is unresolvable for empty selection or empty chapter', () => {
    expect(resolveFeedbackTarget(CHAPTER_HTML, { selectedText: '   ' }).status).toBe(
      'unresolvable',
    );
    expect(resolveFeedbackTarget('', { selectedText: 'hello' }).status).toBe('unresolvable');
  });

  it('accepts an optional cfi without affecting resolution', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, {
      selectedText: 'cruel',
      cfi: '/6/4[epubcfi(/4/2/4)]',
    });
    expect(target.status).toBe('exact');
  });
  it('does not truncate oversized selections into applicable matches', () => {
    const target = resolveFeedbackTarget(`<p>${'a'.repeat(2000)}</p>`, {
      selectedText: 'a'.repeat(2001),
    });
    expect(target.status).toBe('chapter-fallback');
  });
});

describe('applySuggestion', () => {
  it('replaces a range inside a single text node, preserving surrounding markup', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, { selectedText: 'cruel' });
    expect(target.status).toBe('exact');
    if (target.status !== 'exact') return;
    const updated = applySuggestion(CHAPTER_HTML, target, '<strong>kind</strong>');
    expect(updated).toBe(
      '<p>The quick brown fox jumps over the lazy dog.</p><p>Hello <em><strong>kind</strong></em> world!</p>',
    );
  });

  it('replaces a range spanning multiple text nodes and prunes emptied wrappers', () => {
    const target = resolveFeedbackTarget(CHAPTER_HTML, { selectedText: 'cruel world' });
    expect(target.status).toBe('exact');
    if (target.status !== 'exact') return;
    const updated = applySuggestion(CHAPTER_HTML, target, '<strong>kind</strong>');
    expect(updated).toBe(
      '<p>The quick brown fox jumps over the lazy dog.</p><p>Hello <em><strong>kind</strong></em>!</p>',
    );
  });

  it('returns the original HTML for out-of-bounds or empty targets', () => {
    expect(applySuggestion(CHAPTER_HTML, { start: -1, end: 4 }, '<b>x</b>')).toBe(CHAPTER_HTML);
    expect(applySuggestion(CHAPTER_HTML, { start: 0, end: 0 }, '<b>x</b>')).toBe(CHAPTER_HTML);
    expect(applySuggestion(CHAPTER_HTML, { start: 0, end: 9999 }, '<b>x</b>')).toBe(CHAPTER_HTML);
  });
});
