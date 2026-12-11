import type { AuthorPublication, ChapterDraft } from '@do-epub-studio/shared';
import {
  applySuggestion,
  resolveFeedbackTarget,
  type FeedbackAnchor,
} from '../../../../packages/reader-core/src/feedback-locator';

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

export interface ApplyOutcome {
  feedbackId: string;
  kind: 'suggestion' | 'comment';
  status: ApplyItemStatus;
  chapterId: string | null;
  /** Present when a suggestion changed the chapter content. */
  chapterContentHtml?: string;
  reason?: 'not-accepted' | 'unresolvable';
}

/** A suggestion is applicable only after editorial acceptance; a comment only while open. */
export function isApplicableFeedback(row: FeedbackRowLike): boolean {
  return row.kind === 'suggestion' ? row.status === 'accepted' : row.status === 'open';
}

/** Extract the chapter id a feedback anchor's chapter_ref points at (basename minus extension). */
export function chapterIdFromRef(chapterRef: string | null): string | null {
  if (!chapterRef) return null;
  const withoutSuffix = chapterRef.split('#')[0]?.split('?')[0] ?? '';
  const base = withoutSuffix.split('/').pop();
  if (!base) return null;
  return base.replace(/\.[^.]+$/, '');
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
  };
}

function resolveOutcome(publication: AuthorPublication, row: FeedbackRowLike): ResolutionOutcome {
  if (!isApplicableFeedback(row)) {
    return { status: 'not-accepted', chapter: null, target: null };
  }

  const anchor = buildAnchor(row);
  const matchedChapter = publication.chapters.find(
    (chapter) => chapter.id === chapterIdFromRef(row.chapter_ref),
  );
  const scanChapters = (): { chapter: ChapterDraft; target: ResolvedTarget } | null => {
    for (const chapter of publication.chapters) {
      const target = resolveFeedbackTarget(chapter.contentHtml, anchor);
      if (target.status === 'exact' || target.status === 'fuzzy') {
        return { chapter, target };
      }
    }
    return null;
  };

  if (matchedChapter) {
    const target = resolveFeedbackTarget(matchedChapter.contentHtml, anchor);
    if (target.status !== 'unresolvable') {
      return { status: target.status, chapter: matchedChapter, target };
    }
  }
  const scanned = scanChapters();
  if (scanned) {
    return { status: scanned.target.status, chapter: scanned.chapter, target: scanned.target };
  }
  return { status: 'unresolvable', chapter: null, target: null };
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toResolvedItem(row: FeedbackRowLike, outcome: ResolutionOutcome): ResolvedFeedbackItem {
  const item: ResolvedFeedbackItem = {
    feedbackId: row.id,
    kind: row.kind,
    status: outcome.status,
    chapterId: outcome.chapter?.id ?? null,
    chapterTitle: outcome.chapter?.title ?? null,
    beforeText: outcome.target?.matchText ?? null,
    afterText: null,
    note: row.kind === 'comment' ? row.body : null,
  };
  if (item.beforeText !== null && row.kind === 'suggestion') {
    item.afterText = plainText(row.proposed_text ?? '');
  }
  return item;
}

/** Resolve one feedback item against the draft for the preview endpoint. */
export function resolveFeedbackItem(
  publication: AuthorPublication,
  row: FeedbackRowLike,
): ResolvedFeedbackItem {
  return toResolvedItem(row, resolveOutcome(publication, row));
}

/**
 * Resolve one feedback item for the apply endpoint, producing the new
 * chapter content when a suggestion can be spliced in. Items that are not
 * applicable or unresolvable carry a `reason` and must be skipped.
 */
export function prepareFeedbackApply(
  publication: AuthorPublication,
  row: FeedbackRowLike,
): ApplyOutcome {
  const outcome = resolveOutcome(publication, row);
  const base: ApplyOutcome = {
    feedbackId: row.id,
    kind: row.kind,
    status: outcome.status,
    chapterId: outcome.chapter?.id ?? null,
  };
  if (outcome.status === 'not-accepted' || outcome.status === 'unresolvable') {
    return { ...base, reason: outcome.status };
  }
  if (!outcome.chapter || !outcome.target) {
    return { ...base, reason: 'not-accepted' };
  }
  if (row.kind === 'suggestion') {
    const replacement = row.proposed_text ?? '';
    const nextHtml = applySuggestion(outcome.chapter.contentHtml, outcome.target, replacement);
    if (nextHtml !== outcome.chapter.contentHtml) {
      return { ...base, chapterContentHtml: nextHtml };
    }
  }
  return base;
}
