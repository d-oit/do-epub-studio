import { matchBounded } from '@do-epub-studio/shared';
import { deterministicUuid, anchorIdentityKey } from '../../../lib/portability/identity';
import type { NotesExport, ExportedAnnotation } from './notes-types';
import { NOTES_FORMAT_VERSION } from './notes-types';
import { parseHighlightLine, parseBookmarkLine, parseCommentLine } from './notes-line-parsers';
import { MAX_RECORD_LINE } from './notes-limits';

/**
 * Upper bound on accepted Markdown bytes (issue #1619). Enforced by the caller
 * on `file.size` BEFORE `file.text()` and re-checked here on the decoded
 * string, so a multi-megabyte file never reaches the regex stage.
 */
export const NOTES_MAX_TOTAL_CHARS = 3 * 1024 * 1024;

/** The format comment must appear within the first lines of the metadata region. */
const MAX_FORMAT_HEADER_LINES = 16;
/** Header (metadata) region: lines before the first `## ` section, bounded. */
const MAX_HEADER_LINES = 64;
const MAX_HEADER_CHARS = 2048;

/** Classification counters for what the parser did with each line. */
export interface NotesParseReport {
  totalLines: number;
  /** Records successfully parsed into annotations. */
  records: number;
  /** `- ` lines inside a known section that could not be parsed. */
  malformed: number;
  /** Lines skipped for exceeding the per-line length bound. */
  oversizedLines: number;
}

export type NotesParseFailureReason =
  'empty' | 'invalid_format' | 'unsupported_version' | 'too_large';

export type NotesParseResult =
  | { ok: true; export: NotesExport; report: NotesParseReport }
  | { ok: false; reason: NotesParseFailureReason };

/**
 * Metadata comes ONLY from the bounded header region (lines before the first
 * `## ` section), matched per complete line, so body text can never inject
 * metadata (issue #1619). `matchBounded` itself stays untouched.
 */
function headerRegionOf(markdown: string): { region: string; lines: string[] } {
  const allLines = markdown.split('\n');
  const headerLines: string[] = [];
  for (const rawLine of allLines) {
    if (headerLines.length >= MAX_HEADER_LINES) break;
    const line = rawLine.trim();
    if (line.startsWith('## ')) break;
    headerLines.push(line);
  }
  return { region: headerLines.join('\n'), lines: headerLines };
}

function matchHeaderLine(lines: string[], regex: RegExp): RegExpMatchArray | null {
  for (const line of lines) {
    const match = matchBounded(regex, line, Math.max(line.length, 1));
    if (match) return match;
  }
  return null;
}

/** Stable import identity: exact re-imports collide deliberately (idempotent). */
async function stableImportId(params: {
  letter: 'h' | 'b' | 'c';
  identityKey: string;
}): Promise<string> {
  const uuid = await deterministicUuid(`notes-import:${params.identityKey}`);
  return `imported-${params.letter}-${uuid}`;
}

export async function parseNotesMarkdown(markdown: string): Promise<NotesParseResult> {
  if (markdown.trim().length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (markdown.length > NOTES_MAX_TOTAL_CHARS) {
    return { ok: false, reason: 'too_large' };
  }

  const { region, lines: headerLines } = headerRegionOf(markdown);

  const formatLineIdx = headerLines.findIndex((line) =>
    matchBounded(
      /<!--\s*format:\s*do-epub-studio-notes\s+v\d+\s*-->/,
      line,
      Math.max(line.length, 1),
    ),
  );
  if (formatLineIdx < 0 || formatLineIdx >= MAX_FORMAT_HEADER_LINES) {
    return { ok: false, reason: 'invalid_format' };
  }
  const formatMatch = matchBounded(
    /<!--\s*format:\s*(do-epub-studio-notes)\s+v(\d+)\s*-->/,
    headerLines[formatLineIdx] ?? '',
    Math.max((headerLines[formatLineIdx] ?? '').length, 1),
  );
  if (!formatMatch) {
    return { ok: false, reason: 'invalid_format' };
  }
  if (formatMatch[2] !== '1') {
    return { ok: false, reason: 'unsupported_version' };
  }

  const exportedAtMatch = matchHeaderLine(headerLines, /<!--\s*exportedAt:\s*([^>]+?)\s*-->/);
  const bookIdMatch = matchHeaderLine(headerLines, /<!--\s*bookId:\s*([^>]+?)\s*-->/);
  const bookIdentityMatch = matchHeaderLine(headerLines, /<!--\s*bookIdentity:\s*([^>]+?)\s*-->/);
  const titleMatch = matchBounded(/^#\s+(.+?)\s+- Exported Notes\s*$/m, region, MAX_HEADER_CHARS);

  const report: NotesParseReport = {
    totalLines: markdown.split('\n').length,
    records: 0,
    malformed: 0,
    oversizedLines: 0,
  };

  type PendingRecord = {
    letter: 'h' | 'b' | 'c';
    identityKey: string;
    build: (id: string) => ExportedAnnotation;
  };
  const pending: PendingRecord[] = [];

  const sectionLines = markdown.split('\n');
  let inHighlights = false;
  let inBookmarks = false;
  let inComments = false;
  for (const rawLine of sectionLines) {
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
    if (line.length > MAX_RECORD_LINE) {
      report.oversizedLines += 1;
      continue;
    }

    const cfiMatch = matchBounded(/\[(epubcfi\([^)]{1,512}\))\]/, line, line.length);
    const cfi = cfiMatch?.[1];

    if (inHighlights) {
      const parsed = parseHighlightLine(line, cfi);
      if (!parsed) {
        report.malformed += 1;
        continue;
      }
      const identityKey = [
        anchorIdentityKey({
          kind: 'highlight',
          cfi: parsed.cfi,
          selectedText: parsed.selectedText,
          chapterRef: parsed.chapterRef,
        }),
        parsed.color,
        parsed.note ?? '',
      ].join('|');
      pending.push({
        letter: 'h',
        identityKey,
        build: (id) => ({
          type: 'highlight',
          id,
          selectedText: parsed.selectedText,
          color: parsed.color,
          note: parsed.note,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          locator: parsed.cfi
            ? { cfi: parsed.cfi, selectedText: parsed.selectedText, chapterRef: parsed.chapterRef }
            : null,
        }),
      });
    } else if (inBookmarks) {
      const parsed = parseBookmarkLine(line, cfi);
      if (!parsed) {
        report.malformed += 1;
        continue;
      }
      const identityKey = [
        anchorIdentityKey({
          kind: 'bookmark',
          cfi: parsed.cfi,
          selectedText: parsed.selectedText,
          chapterRef: parsed.chapterRef,
        }),
        parsed.label ?? '',
      ].join('|');
      pending.push({
        letter: 'b',
        identityKey,
        build: (id) => ({
          type: 'bookmark',
          id,
          label: parsed.label,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          locator: {
            cfi: parsed.cfi ?? '',
            selectedText: parsed.selectedText,
            chapterRef: parsed.chapterRef,
          },
        }),
      });
    } else if (inComments) {
      const parsed = parseCommentLine(line, cfi);
      if (!parsed) {
        report.malformed += 1;
        continue;
      }
      const identityKey = anchorIdentityKey({
        kind: 'comment',
        cfi: parsed.cfi,
        selectedText: parsed.quote,
        chapterRef: undefined,
        body: parsed.body,
      });
      pending.push({
        letter: 'c',
        identityKey,
        build: (id) => ({
          type: 'comment',
          id,
          body: parsed.body,
          status: 'open',
          visibility: 'shared',
          parentCommentId: null,
          selectedText: parsed.quote ?? null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          locator: parsed.cfi ? { cfi: parsed.cfi, selectedText: parsed.quote ?? undefined } : null,
        }),
      });
    }
  }

  report.records = pending.length;
  const ids = await Promise.all(
    pending.map((record) =>
      stableImportId({ letter: record.letter, identityKey: record.identityKey }),
    ),
  );
  const annotations = pending.map((record, i) => record.build(definedId(ids[i])));

  return {
    ok: true,
    export: {
      format: 'do-epub-studio-notes',
      version: NOTES_FORMAT_VERSION,
      exportedAt: exportedAtMatch?.[1] ?? new Date().toISOString(),
      bookTitle: titleMatch?.[1] ?? 'Imported Book',
      bookId: bookIdMatch?.[1] ?? null,
      bookIdentity: bookIdentityMatch?.[1] ?? null,
      annotations,
    },
    report,
  };
}

function definedId(id: string | undefined): string {
  if (id === undefined) throw new Error('stable import id generation failed');
  return id;
}
