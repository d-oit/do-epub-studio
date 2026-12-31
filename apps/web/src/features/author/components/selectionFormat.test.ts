import { describe, expect, it } from 'vitest';
import {
  applyBlockFormat,
  applyFormat,
  detectExistingWrap,
  type SelectionRange,
} from './selectionFormat';

function range(start: number, end: number, text: string): SelectionRange {
  return { start, end, text };
}

describe('detectExistingWrap', () => {
  it('returns wrap boundaries when the range is immediately wrapped', () => {
    const content = '<strong>bold</strong>';
    expect(detectExistingWrap(content, 8, 12, 'strong')).toEqual({ wrapStart: 0, wrapEnd: 21 });
  });

  it('returns null when the range is not wrapped', () => {
    expect(detectExistingWrap('plain', 0, 5, 'strong')).toBeNull();
  });
});

describe('applyFormat', () => {
  it('wraps the selected text and selects it inside the tags', () => {
    const result = applyFormat('hello world', range(0, 5, 'hello'), 'strong', 'Bold text');
    expect(result.newContent).toBe('<strong>hello</strong> world');
    expect(result.newSelectionStart).toBe(8);
    expect(result.newSelectionEnd).toBe(13);
  });

  it('unwraps when the selection is already wrapped in the same tag', () => {
    const result = applyFormat('<strong>hello</strong>', range(8, 13, 'hello'), 'strong', 'Bold');
    expect(result.newContent).toBe('hello');
    expect(result.newSelectionStart).toBe(0);
    expect(result.newSelectionEnd).toBe(5);
  });

  it('keeps raw selected markup unescaped (no double-encoding of entities)', () => {
    const result = applyFormat(
      'Fish &amp; Chips',
      range(0, 16, 'Fish &amp; Chips'),
      'strong',
      'Bold text',
    );
    expect(result.newContent).toBe('<strong>Fish &amp; Chips</strong>');
  });

  it('escapes the translated placeholder before inserting it into markup', () => {
    const result = applyFormat('', range(0, 0, ''), 'strong', 'A & B <C>');
    expect(result.newContent).toBe('<strong>A &amp; B &lt;C&gt;</strong>');
    expect(result.newSelectionStart).toBe(result.newContent.length);
    expect(result.newSelectionEnd).toBe(result.newContent.length);
  });
});

describe('applyBlockFormat', () => {
  it('wraps a single plain line and selects the content inside the tags', () => {
    const result = applyBlockFormat('hello', range(0, 5, 'hello'), 'h2', 'Heading');
    expect(result.newContent).toBe('<h2>hello</h2>');
    expect(result.newSelectionStart).toBe(4);
    expect(result.newSelectionEnd).toBe(9);
  });

  it('wraps the current line when the cursor is inside it with no selection', () => {
    const result = applyBlockFormat('hello', range(2, 2, ''), 'h2', 'Heading');
    expect(result.newContent).toBe('<h2>hello</h2>');
  });

  it('expands a partial selection to the full line', () => {
    const result = applyBlockFormat('first\nsecond\nthird', range(7, 10, 'sec'), 'p', 'Text');
    expect(result.newContent).toBe('first\n<p>second</p>\nthird');
    expect(result.newSelectionStart).toBe(9);
    expect(result.newSelectionEnd).toBe(15);
  });

  it('unwraps a line already wrapped in the same tag (toggle off)', () => {
    const result = applyBlockFormat('<h2>hello</h2>', range(4, 9, 'hello'), 'h2', 'Heading');
    expect(result.newContent).toBe('hello');
    expect(result.newSelectionStart).toBe(0);
    expect(result.newSelectionEnd).toBe(5);
  });

  it('replaces an existing block tag instead of nesting when changing level', () => {
    const result = applyBlockFormat(
      '<h2>Title</h2>',
      range(0, 13, '<h2>Title</h2>'),
      'h3',
      'Heading',
    );
    expect(result.newContent).toBe('<h3>Title</h3>');
    expect(result.newSelectionStart).toBe(4);
    expect(result.newSelectionEnd).toBe(9);
  });

  it('replaces a paragraph tag with a blockquote tag', () => {
    const result = applyBlockFormat(
      '<p>quote</p>',
      range(0, 12, '<p>quote</p>'),
      'blockquote',
      'Q',
    );
    expect(result.newContent).toBe('<blockquote>quote</blockquote>');
  });

  it('does not treat inline tags as an existing block wrap', () => {
    const result = applyBlockFormat(
      '<strong>text</strong>',
      range(0, 21, '<strong>text</strong>'),
      'h2',
      'Heading',
    );
    expect(result.newContent).toBe('<h2><strong>text</strong></h2>');
  });

  it('wraps each line of a multi-line selection in its own tag pair', () => {
    const result = applyBlockFormat('one\ntwo', range(0, 7, 'one\ntwo'), 'h2', 'Heading');
    expect(result.newContent).toBe('<h2>one</h2>\n<h2>two</h2>');
    expect(result.newSelectionStart).toBe(4);
    expect(result.newSelectionEnd).toBe(20);
  });

  it('unwraps each line of a multi-line selection without leaving mismatched tags', () => {
    const content = '<h2>one</h2>\n<h2>two</h2>';
    const result = applyBlockFormat(content, range(0, content.length, content), 'h2', 'Heading');
    expect(result.newContent).toBe('one\ntwo');
    expect(result.newSelectionStart).toBe(0);
    expect(result.newSelectionEnd).toBe(7);
  });

  it('retags each line of a multi-line selection', () => {
    const content = '<h2>one</h2>\n<h2>two</h2>';
    const result = applyBlockFormat(content, range(0, content.length, content), 'h3', 'Heading');
    expect(result.newContent).toBe('<h3>one</h3>\n<h3>two</h3>');
  });

  it('leaves blank lines unchanged inside a multi-line selection', () => {
    const result = applyBlockFormat('one\n\ntwo', range(0, 7, 'one\n\ntwo'), 'h2', 'Heading');
    expect(result.newContent).toBe('<h2>one</h2>\n\n<h2>two</h2>');
  });

  it('escapes the translated placeholder inserted on a blank line', () => {
    const result = applyBlockFormat('', range(0, 0, ''), 'p', 'A & B');
    expect(result.newContent).toBe('<p>A &amp; B</p>');
    expect(result.newSelectionStart).toBe(3);
    expect(result.newSelectionEnd).toBe(12);
  });
});
