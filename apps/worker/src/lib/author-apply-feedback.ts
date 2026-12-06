import type { AuthorPublication, ChapterDraft } from '@do-epub-studio/shared';
import {
  applySuggestion,
  resolveFeedbackTarget,
  type FeedbackAnchor,
} from '@do-epub-studio/reader-core/epub-draft';

/**
 * Minimal editorial-feedback row shape consumed by the apply-feedback
 * preview/apply routes (mirrors the creator route's FeedbackRow).
 */
export interface FeedbackRowLike {
  [key: string]: string | number | null | undefined;
  id: string;
  kind: 'suggestion' | 'comment';
  status: string;
  chapter_ref: string | null;
  cfi?: string | null;
  selected_text: string | null;
  prefix: string | null;
  suffix: string | null;
  body: string;
  proposed_text: string | null;
}

export type ApplyItemStatus =
  'exact' | 'fuzzy' | 'chapter-fallback' | 'unresolvable' | 'not-accepted';

export interface ResolvedFeedbackItem {
  feedbackId: string;
  kind: 'suggestion' | 'comment';
  status: ApplyItemStatus;
  chapterId: string | null;
  chapterTitle: string | null;
  beforeText: string | null;
  afterText: string | null;
  note: string | null;
}

export interface ApplyOutcome extends ResolvedFeedbackItem {
  /** Present when a suggestion changed the chapter content. */
  chapterContentHtml?: string;
  reason?: 'not-accepted' | 'unresolvable';
}

/** Only an editor-accepted suggestion may be applied to a manuscript. */
export function isApplicableFeedback(row: FeedbackRowLike): boolean {
  return row.kind === 'suggestion' && row.status === 'accepted';
}

function normalizedChapterRef(chapterRef: string | null): string | null {
  if (!chapterRef || chapterRef.startsWith('epubcfi(')) return null;
  let end = chapterRef.length;
  const hash = chapterRef.indexOf('#');
  const query = chapterRef.indexOf('?');
  if (hash >= 0 && hash < end) end = hash;
  if (query >= 0 && query < end) end = query;
  const path = chapterRef.slice(0, end);
  if (!path || path.startsWith('/') || path.includes('\\')) return null;
  const output: string[] = [];
  for (const encodedPart of path.split('/')) {
    if (!encodedPart) continue;
    let part: string;
    try {
      part = decodeURIComponent(encodedPart);
    } catch {
      return null;
    }
    if (part.includes('/') || part.includes('\\')) return null;
    if (part === '.') continue;
    if (part === '..') {
      if (output.length === 0) return null;
      output.pop();
    } else {
      output.push(part);
    }
  }
  return output.join('/');
}

function basenameWithoutExtension(path: string): string | null {
  const slash = path.lastIndexOf('/');
  let base = path.slice(slash + 1);
  if (!base) return null;
  const dot = base.lastIndexOf('.');
  if (dot > 0) base = base.slice(0, dot);
  return base;
}

function cfiChapterAssertion(chapterRef: string | null): string | null {
  if (!chapterRef?.startsWith('epubcfi(')) return null;
  const bang = chapterRef.indexOf('!');
  if (bang < 0) return null;
  const open = chapterRef.lastIndexOf('[', bang);
  if (open < 0) return null;
  const close = chapterRef.indexOf(']', open + 1);
  if (close < 0 || close > bang) return null;
  const value = chapterRef.slice(open + 1, close);
  let normalized = '';
  for (let index = 0; index < value.length; index += 1) {
    let code = value.charCodeAt(index);
    if (code === 0x5e && index + 1 < value.length) {
      index += 1;
      code = value.charCodeAt(index);
    }
    if (code >= 0x41 && code <= 0x5a) code += 0x20;
    normalized += String.fromCharCode(code);
  }
  return normalized || null;
}

/** Extract a chapter id or source path basename from the feedback anchor. */
export function chapterIdFromRef(chapterRef: string | null): string | null {
  const assertion = cfiChapterAssertion(chapterRef);
  if (assertion) return assertion;
  const normalized = normalizedChapterRef(chapterRef);
  return normalized ? basenameWithoutExtension(normalized) : null;
}

interface ResolvedTarget {
  status: 'exact' | 'fuzzy' | 'chapter-fallback';
  start: number;
  end: number;
  matchText: string;
}

interface ResolutionOutcome {
  status: ApplyItemStatus;
  chapter: ChapterDraft | null;
  target: ResolvedTarget | null;
}

function buildAnchor(row: FeedbackRowLike): FeedbackAnchor {
  return {
    selectedText: row.selected_text ?? '',
    prefix: row.prefix ?? undefined,
    suffix: row.suffix ?? undefined,
    cfi: row.cfi ?? undefined,
  };
}

function findMatchedChapter(
  publication: AuthorPublication,
  chapterRef: string | null,
): ChapterDraft | null {
  const normalizedRef = normalizedChapterRef(chapterRef);
  if (normalizedRef) {
    const exact = publication.chapters.filter(
      (chapter) => normalizedChapterRef(chapter.sourceRef ?? null) === normalizedRef,
    );
    if (exact.length === 1) return exact[0] ?? null;
  }

  const chapterId = chapterIdFromRef(chapterRef);
  if (chapterId) {
    const byId = publication.chapters.find((chapter) => chapter.id === chapterId);
    if (byId) return byId;
  }

  const refBase = normalizedRef ? basenameWithoutExtension(normalizedRef) : null;
  if (!refBase) return null;
  const bySourceBase = publication.chapters.filter(
    (chapter) => basenameWithoutExtension(chapter.sourceRef ?? '') === refBase,
  );
  return bySourceBase.length === 1 ? (bySourceBase[0] ?? null) : null;
}

function resolveOutcome(publication: AuthorPublication, row: FeedbackRowLike): ResolutionOutcome {
  if (!isApplicableFeedback(row)) {
    return { status: 'not-accepted', chapter: null, target: null };
  }

  const anchor = buildAnchor(row);
  const matchedChapter = findMatchedChapter(publication, row.chapter_ref);
  if (matchedChapter) {
    const target = resolveFeedbackTarget(matchedChapter.contentHtml, anchor);
    if (target.status !== 'unresolvable') {
      return { status: target.status, chapter: matchedChapter, target };
    }
    return { status: 'unresolvable', chapter: null, target: null };
  }

  let matched: { chapter: ChapterDraft; target: ResolvedTarget } | null = null;
  for (const chapter of publication.chapters) {
    const target = resolveFeedbackTarget(chapter.contentHtml, anchor);
    if (target.status !== 'exact' && target.status !== 'fuzzy') continue;
    if (matched) return { status: 'unresolvable', chapter: null, target: null };
    matched = { chapter, target };
  }
  return matched
    ? { status: matched.target.status, chapter: matched.chapter, target: matched.target }
    : { status: 'unresolvable', chapter: null, target: null };
}

function escapeHtmlText(value: string): string {
  let escaped = '';
  for (const character of value) {
    switch (character) {
      case '&':
        escaped += '&amp;';
        break;
      case '<':
        escaped += '&lt;';
        break;
      case '>':
        escaped += '&gt;';
        break;
      case '"':
        escaped += '&quot;';
        break;
      case "'":
        escaped += '&#39;';
        break;
      default:
        escaped += character;
    }
  }
  return escaped;
}

function toResolvedItem(row: FeedbackRowLike, outcome: ResolutionOutcome): ResolvedFeedbackItem {
  return {
    feedbackId: row.id,
    kind: row.kind,
    status: outcome.status,
    chapterId: outcome.chapter?.id ?? null,
    chapterTitle: outcome.chapter?.title ?? null,
    beforeText: outcome.target?.matchText ?? null,
    afterText: row.kind === 'suggestion' && outcome.target ? (row.proposed_text ?? '') : null,
    note: row.kind === 'comment' ? row.body : null,
  };
}

/**
 * Resolve one feedback item for preview/application. Only exact and fuzzy
 * accepted-suggestion matches produce a replacement; whole-chapter fallback
 * is preview-only and therefore always skipped.
 */
export function prepareFeedbackApply(
  publication: AuthorPublication,
  row: FeedbackRowLike,
): ApplyOutcome {
  const resolution = resolveOutcome(publication, row);
  const base: ApplyOutcome = toResolvedItem(row, resolution);
  if (resolution.status === 'not-accepted') return { ...base, reason: 'not-accepted' };
  if (resolution.status === 'unresolvable' || resolution.status === 'chapter-fallback') {
    return { ...base, reason: 'unresolvable' };
  }
  if (!resolution.chapter || !resolution.target || row.kind !== 'suggestion') {
    return { ...base, reason: 'unresolvable' };
  }
  const replacement = escapeHtmlText(row.proposed_text ?? '');
  const nextHtml = applySuggestion(resolution.chapter.contentHtml, resolution.target, replacement);
  return nextHtml !== resolution.chapter.contentHtml
    ? { ...base, chapterContentHtml: nextHtml }
    : base;
}
