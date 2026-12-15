import { matchBounded } from '@do-epub-studio/shared';
import type { NotesExport, ExportedAnnotation } from './notes-types';
import { NOTES_FORMAT_VERSION, MAX_NOTES_TITLE_LENGTH } from './notes-types';

const MAX_HEADER_LINES = 16;
const MAX_METADATA_LINE = 512;
const MAX_TITLE_LINE = 1024;
const MAX_RECORDS = 2000;
const MAX_LINE_LENGTH = 4096;

const FORMAT_LINE_RE = /^<!--\s*format:\s*(do-epub-studio-notes)\s+v(\d+)\s*-->$/;
const EXPORTED_AT_LINE_RE = /^<!--\s*exportedAt:\s*([^>]+?)\s*-->$/;
const BOOK_ID_LINE_RE = /^<!--\s*bookId:\s*([^>]+?)\s*-->$/;
const TITLE_LINE_RE = /^#\s+(.+?)\s+- Exported Notes$/;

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
  if (inside.length > 600 || !inside.startsWith('epubcfi(') || !inside.endsWith(')')) {
    return null;
  }
  return inside;
}

function findChapterInParens(text: string): string | null {
  const open = text.indexOf('(');
  if (open < 0) return null;
  const close = text.indexOf(')', open + 1);
  if (close < 0 || close - open - 1 > 255) return null;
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

function removeCfiFromText(rest: string, cfi: string): { text: string; cfiFound: string | null } {
  const start = rest.indexOf('[epubcfi(');
  if (start < 0) return { text: rest, cfiFound: null };
  let depth = 1;
  let i = start + '[epubcfi('.length;
  while (i < rest.length && depth > 0) {
    const ch = rest[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    i += 1;
  }
  return { text: rest.slice(0, start) + rest.slice(i), cfiFound: cfi };
}

function removeChapterFromText(rest: string, chapterRef: string | undefined): string {
  if (chapterRef === undefined) return rest;
  const open = rest.indexOf('(');
  const close = rest.indexOf(')', open) + 1;
  return rest.slice(0, open) + rest.slice(close);
}

function parseHighlightLine(line: string, fallbackCfi: string | undefined): ParsedHighlight | null {
  if (!line.startsWith('- ')) return null;
  let rest = line.slice(2);
  if (rest.length > 4096) return null;
  if (rest.startsWith('"')) rest = rest.slice(1);
  const closingQuote = rest.indexOf('" [');
  if (closingQuote >= 0) rest = rest.slice(0, closingQuote) + rest.slice(closingQuote + 1);
  else if (rest.endsWith('"')) rest = rest.slice(0, -1);

  const cfi = findCfiInBrackets(rest);
  if (cfi) {
    const result = removeCfiFromText(rest, cfi);
    rest = result.text;
  }

  const chapterRef = findChapterInParens(rest) ?? undefined;
  rest = removeChapterFromText(rest, chapterRef);

  const colorMatch = rest.match(/\((#[0-9a-fA-F]{3,8})\)/);
  const color = colorMatch?.[1] ?? '#ffeb3b';
  if (colorMatch) {
    const open = rest.indexOf(colorMatch[0]);
    rest = rest.slice(0, open) + rest.slice(open + colorMatch[0].length);
  }

  const note = findNoteAfterDash(rest);
  const selectedText = (note ? rest.slice(0, rest.indexOf('— ')).trim() : rest.trim()).slice(
    0,
    2048,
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

function parseBookmarkLine(line: string, fallbackCfi: string | undefined): ParsedBookmark | null {
  if (!line.startsWith('- ')) return null;
  let rest = line.slice(2);
  if (rest.length > 4096) return null;
  if (rest.startsWith('"')) rest = rest.slice(1);
  const closingQuote = rest.indexOf('" [');
  if (closingQuote >= 0) rest = rest.slice(0, closingQuote) + rest.slice(closingQuote + 1);
  else if (rest.endsWith('"')) rest = rest.slice(0, -1);

  const cfi = findCfiInBrackets(rest);
  if (cfi) {
    const result = removeCfiFromText(rest, cfi);
    rest = result.text;
  }

  const chapterRef = findChapterInParens(rest) ?? undefined;
  rest = removeChapterFromText(rest, chapterRef);

  const label = findNoteAfterDash(rest);
  const selectedText = (label ? rest.slice(0, rest.indexOf('— ')).trim() : rest.trim()).slice(
    0,
    2048,
  );
  if (selectedText.length === 0) return null;

  return {
    selectedText,
    label,
    cfi: cfi ?? fallbackCfi ?? null,
    chapterRef,
  };
}

function parseCommentLine(line: string, fallbackCfi: string | undefined): ParsedComment | null {
  if (!line.startsWith('- ')) return null;
  let rest = line.slice(2);
  if (rest.length > 4096) return null;

  const cfi = findCfiInBrackets(rest);
  if (cfi) {
    const result = removeCfiFromText(rest, cfi);
    rest = result.text;
  }

  const noteIdx = rest.indexOf('— "');
  let body = rest;
  let quote: string | null = null;
  if (noteIdx >= 0) {
    body = rest.slice(0, noteIdx).trim();
    const after = rest.slice(noteIdx + 3);
    const close = after.lastIndexOf('"');
    if (close > 0) {
      quote = after.slice(0, close).slice(0, 2048);
    } else {
      quote = after.slice(0, 2048);
    }
  }
  if (body.length === 0) return null;

  return {
    body: body.slice(0, 2048),
    quote,
    cfi: cfi ?? fallbackCfi ?? null,
  };
}

function collectHeaderLines(lines: string[]): string[] {
  const headerLines: string[] = [];
  for (const raw of lines.slice(0, MAX_HEADER_LINES)) {
    const line = raw.trimEnd();
    if (line.startsWith('## ')) break;
    headerLines.push(line);
  }
  return headerLines;
}

function matchHeaderLine(lines: string[], re: RegExp, maxLen: number): RegExpExecArray | null {
  for (const line of lines) {
    const match = matchBounded(re, line, maxLen);
    if (match) return match;
  }
  return null;
}

function fnv1aHex(basis: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < basis.length; i += 1) {
    hash ^= basis.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stableImportId(
  kind: 'h' | 'b' | 'c',
  basisParts: string[],
  counts: Map<string, number>,
): string {
  const basis = basisParts.join('\u0000');
  const count = counts.get(basis) ?? 0;
  counts.set(basis, count + 1);
  const digest = fnv1aHex(basis);
  return count === 0 ? `imported-${kind}-${digest}` : `imported-${kind}-${digest}-${count}`;
}

export function parseNotesMarkdown(markdown: string): NotesExport | null {
  const warnings: string[] = [];
  const lines = markdown.split('\n');
  const headerLines = collectHeaderLines(lines);

  const formatMatch = matchHeaderLine(headerLines, FORMAT_LINE_RE, MAX_METADATA_LINE);
  if (!formatMatch) return null;
  if (formatMatch[2] !== '1') return null;

  const exportedAtMatch = matchHeaderLine(headerLines, EXPORTED_AT_LINE_RE, MAX_METADATA_LINE);
  const bookIdMatch = matchHeaderLine(headerLines, BOOK_ID_LINE_RE, MAX_METADATA_LINE);
  const titleMatch = matchHeaderLine(headerLines, TITLE_LINE_RE, MAX_TITLE_LINE);
  const bookId = bookIdMatch?.[1] ?? null;

  const annotations: ExportedAnnotation[] = [];
  const idCounts = new Map<string, number>();
  let oversizedLines = 0;
  let malformedRecords = 0;
  let overflowRecords = 0;

  let inHighlights = false;
  let inBookmarks = false;
  let inComments = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '## Highlights') {
      inHighlights = true;
      inBookmarks = false;
      inComments = false;
      continue;
    }
    if (line === '## Bookmarks') {
      inHighlights = false;
      inBookmarks = true;
      inComments = false;
      continue;
    }
    if (line === '## Comments') {
      inHighlights = false;
      inBookmarks = false;
      inComments = true;
      continue;
    }
    if (line.startsWith('## ') || line.startsWith('# ')) {
      inHighlights = false;
      inBookmarks = false;
      inComments = false;
      continue;
    }
    if (!line.startsWith('- ')) continue;
    if (line.length > MAX_LINE_LENGTH) {
      oversizedLines += 1;
      continue;
    }
    if (annotations.length >= MAX_RECORDS) {
      overflowRecords += 1;
      continue;
    }

    const cfiMatch = matchBounded(/\[(epubcfi\([^)]{1,512}\))\]/, line, MAX_LINE_LENGTH);
    const cfi = cfiMatch?.[1];

    if (inHighlights) {
      const parsed = parseHighlightLine(line, cfi);
      if (parsed) {
        annotations.push({
          type: 'highlight',
          id: stableImportId(
            'h',
            [
              bookId ?? '',
              parsed.selectedText,
              parsed.cfi ?? '',
              parsed.chapterRef ?? '',
              parsed.note ?? '',
              parsed.color,
            ],
            idCounts,
          ),
          selectedText: parsed.selectedText,
          color: parsed.color,
          note: parsed.note,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          locator: parsed.cfi
            ? { cfi: parsed.cfi, selectedText: parsed.selectedText, chapterRef: parsed.chapterRef }
            : null,
        });
      } else {
        malformedRecords += 1;
      }
    } else if (inBookmarks) {
      const parsed = parseBookmarkLine(line, cfi);
      if (parsed) {
        annotations.push({
          type: 'bookmark',
          id: stableImportId(
            'b',
            [
              bookId ?? '',
              parsed.selectedText,
              parsed.cfi ?? '',
              parsed.chapterRef ?? '',
              parsed.label ?? '',
            ],
            idCounts,
          ),
          label: parsed.label,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          locator: {
            cfi: parsed.cfi ?? '',
            selectedText: parsed.selectedText,
            chapterRef: parsed.chapterRef,
          },
        });
      } else {
        malformedRecords += 1;
      }
    } else if (inComments) {
      const parsed = parseCommentLine(line, cfi);
      if (parsed) {
        annotations.push({
          type: 'comment',
          id: stableImportId(
            'c',
            [bookId ?? '', parsed.body, parsed.cfi ?? '', parsed.quote ?? ''],
            idCounts,
          ),
          body: parsed.body,
          status: 'open',
          visibility: 'shared',
          parentCommentId: null,
          selectedText: parsed.quote ?? null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          locator: parsed.cfi ? { cfi: parsed.cfi, selectedText: parsed.quote ?? undefined } : null,
        });
      } else {
        malformedRecords += 1;
      }
    }
  }

  if (oversizedLines > 0) {
    warnings.push(
      `${oversizedLines} record line(s) exceeded ${MAX_LINE_LENGTH} characters and were skipped.`,
    );
  }
  if (malformedRecords > 0) {
    warnings.push(`${malformedRecords} malformed record line(s) were skipped.`);
  }
  if (overflowRecords > 0) {
    warnings.push(
      `Record limit of ${MAX_RECORDS} reached; ${overflowRecords} record(s) were skipped.`,
    );
  }

  return {
    format: 'do-epub-studio-notes',
    version: NOTES_FORMAT_VERSION,
    exportedAt: exportedAtMatch?.[1] ?? new Date().toISOString(),
    bookTitle: (titleMatch?.[1] ?? 'Imported Book').slice(0, MAX_NOTES_TITLE_LENGTH),
    bookId,
    annotations,
    warnings,
    skippedRecords: oversizedLines + malformedRecords + overflowRecords,
  };
}
