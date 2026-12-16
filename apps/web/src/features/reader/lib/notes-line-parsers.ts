/**
 * Record-line parsers for the notes Markdown interchange format (issue #1619).
 * Pure text-to-record parsing: helpers only slice length-checked strings, and
 * the one regex they run (the color marker) is routed through `matchBounded`
 * with MAX_RECORD_LINE so no pattern executes on unbounded input (ADR-034).
 */
import { matchBounded } from '@do-epub-studio/shared';
import {
  MAX_CFI_CHARS,
  MAX_CHAPTER_CHARS,
  MAX_RECORD_LINE,
  MAX_SELECTED_TEXT,
} from './notes-limits';

function findCfiInBrackets(text: string): string | null {
  const markerIdx = text.indexOf('[epubcfi(');
  if (markerIdx < 0) return null;
  let depth = 1;
  let i = markerIdx + '[epubcfi('.length;
  while (i < text.length && depth > 0) {
    const ch = text.charAt(i);
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    i += 1;
  }
  if (depth !== 0) return null;
  const close = i - 1;
  const inside = text.slice(markerIdx + 1, close);
  if (inside.length > MAX_CFI_CHARS || !inside.startsWith('epubcfi(') || !inside.endsWith(')')) {
    return null;
  }
  return inside;
}

function findChapterInParens(text: string): string | null {
  const open = text.indexOf('(');
  if (open < 0) return null;
  const close = text.indexOf(')', open + 1);
  if (close < 0 || close - open - 1 > MAX_CHAPTER_CHARS) return null;
  const inside = text.slice(open + 1, close);
  if (inside.startsWith('#')) return null;
  return inside;
}

function findNoteAfterDash(text: string): string | null {
  const idx = text.indexOf('— ');
  if (idx < 0) return null;
  return text.slice(idx + 2);
}

interface ParsedHighlight {
  selectedText: string;
  color: string;
  note: string | null;
  cfi: string | null;
  chapterRef: string | undefined;
}

interface ParsedBookmark {
  selectedText: string;
  label: string | null;
  cfi: string | null;
  chapterRef: string | undefined;
}

interface ParsedComment {
  body: string;
  quote: string | null;
  cfi: string | null;
}

function removeCfiFromText(rest: string): string {
  const start = rest.indexOf('[epubcfi(');
  if (start < 0) return rest;
  let depth = 1;
  let i = start + '[epubcfi('.length;
  while (i < rest.length && depth > 0) {
    const ch = rest[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    i += 1;
  }
  return rest.slice(0, start) + rest.slice(i);
}

function removeChapterFromText(rest: string, chapterRef: string | undefined): string {
  if (chapterRef === undefined) return rest;
  const open = rest.indexOf('(');
  const close = rest.indexOf(')', open) + 1;
  return rest.slice(0, open) + rest.slice(close);
}

export function parseHighlightLine(
  line: string,
  fallbackCfi: string | undefined,
): ParsedHighlight | null {
  if (!line.startsWith('- ')) return null;
  let rest = line.slice(2);
  if (rest.startsWith('"')) rest = rest.slice(1);
  const closingQuote = rest.indexOf('" [');
  if (closingQuote >= 0) rest = rest.slice(0, closingQuote) + rest.slice(closingQuote + 1);
  else if (rest.endsWith('"')) rest = rest.slice(0, -1);

  const cfi = findCfiInBrackets(rest);
  if (cfi) {
    rest = removeCfiFromText(rest);
  }

  const chapterRef = findChapterInParens(rest) ?? undefined;
  rest = removeChapterFromText(rest, chapterRef);

  const colorMatch = matchBounded(/\((#[0-9a-fA-F]{3,8})\)/, rest, MAX_RECORD_LINE);
  const color = colorMatch?.[1] ?? '#ffeb3b';
  if (colorMatch) {
    const open = rest.indexOf(colorMatch[0]);
    rest = rest.slice(0, open) + rest.slice(open + colorMatch[0].length);
  }

  const note = findNoteAfterDash(rest);
  const selectedText = (note ? rest.slice(0, rest.indexOf('— ')).trim() : rest.trim()).slice(
    0,
    MAX_SELECTED_TEXT,
  );
  if (selectedText.length === 0) return null;

  return {
    selectedText,
    color,
    note,
    cfi: cfi ?? fallbackCfi ?? null,
    chapterRef,
  };
}

export function parseBookmarkLine(
  line: string,
  fallbackCfi: string | undefined,
): ParsedBookmark | null {
  if (!line.startsWith('- ')) return null;
  let rest = line.slice(2);
  if (rest.startsWith('"')) rest = rest.slice(1);
  const closingQuote = rest.indexOf('" [');
  if (closingQuote >= 0) rest = rest.slice(0, closingQuote) + rest.slice(closingQuote + 1);
  else if (rest.endsWith('"')) rest = rest.slice(0, -1);

  const cfi = findCfiInBrackets(rest);
  if (cfi) {
    rest = removeCfiFromText(rest);
  }

  const chapterRef = findChapterInParens(rest) ?? undefined;
  rest = removeChapterFromText(rest, chapterRef);

  const label = findNoteAfterDash(rest);
  const selectedText = (label ? rest.slice(0, rest.indexOf('— ')).trim() : rest.trim()).slice(
    0,
    MAX_SELECTED_TEXT,
  );
  if (selectedText.length === 0) return null;

  return {
    selectedText,
    label,
    cfi: cfi ?? fallbackCfi ?? null,
    chapterRef,
  };
}

export function parseCommentLine(
  line: string,
  fallbackCfi: string | undefined,
): ParsedComment | null {
  if (!line.startsWith('- ')) return null;
  let rest = line.slice(2);

  const cfi = findCfiInBrackets(rest);
  if (cfi) {
    rest = removeCfiFromText(rest);
  }

  const noteIdx = rest.indexOf('— "');
  let body = rest;
  let quote: string | null = null;
  if (noteIdx >= 0) {
    body = rest.slice(0, noteIdx).trim();
    const after = rest.slice(noteIdx + 3);
    const close = after.lastIndexOf('"');
    if (close > 0) {
      quote = after.slice(0, close).slice(0, MAX_SELECTED_TEXT);
    } else {
      quote = after.slice(0, MAX_SELECTED_TEXT);
    }
  }
  if (body.length === 0) return null;

  return {
    body: body.slice(0, MAX_SELECTED_TEXT),
    quote,
    cfi: cfi ?? fallbackCfi ?? null,
  };
}
