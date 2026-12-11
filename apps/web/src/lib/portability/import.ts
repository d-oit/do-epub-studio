import {
  PortabilityEnvelopeSchema,
  type PortabilityEnvelope,
  type PortabilityItem,
  type PortabilityPublicationItem,
} from '@do-epub-studio/schema';
import {
  interchangeDocumentToState,
  type InterchangeState,
} from '../../features/reader/lib/annotation-interchange';
import { anchorIdentityKey } from './identity';

/**
 * Import analysis and planning for data portability.
 *
 * `analyzeImport` is pure and non-mutating: it validates the envelope (Zod),
 * compares it against the current reader state, and produces a conflict
 * preview. Planning (`planImport` in `./plan`) turns a confirmed preview
 * into explicit entity operations with stable remapped ids and idempotency
 * mutation ids — nothing touches the server or stores until the caller
 * executes the plan.
 */

export type AnchorQuality = 'exact' | 'weak' | 'unanchored';

export interface PreviewAnnotation {
  kind: 'highlight' | 'bookmark' | 'comment';
  sourceId: string;
  targetId: string;
  anchorQuality: AnchorQuality;
  status: 'new' | 'duplicate' | 'conflict';
}

export interface ReanchorReport {
  exact: number;
  weak: number;
  unanchored: number;
}

export interface PreviewPublication {
  bookId: string;
  title: string;
  progressStatus: 'new' | 'update' | 'identical' | 'skip';
  /** Current server revision of the book's progress (0 when there is none). */
  currentProgressRevision: number;
  annotations: PreviewAnnotation[];
  reanchorReport: ReanchorReport;
}

export interface ReadinessBookState extends InterchangeState {
  progress: {
    locator: { cfi?: string } | null;
    progressPercent: number;
    updatedAt: string | null;
    revision: number;
  } | null;
}

export interface PortabilityPreview {
  envelope: PortabilityEnvelope;
  scope: 'book' | 'account';
  publications: PreviewPublication[];
  /** Books in the archive that are absent from the current library (skipped). */
  missingBooks: Array<{ bookId: string; title: string }>;
  preferences: { present: boolean; identical: boolean } | null;
  summary: {
    totalAnnotations: number;
    newAnnotations: number;
    duplicateAnnotations: number;
    conflictAnnotations: number;
    books: number;
    skippedBooks: number;
  };
}

/** Quick locator validity check matching what `tryReanchor` accepts as input. */
function cfiOk(cfi: string | null | undefined): boolean {
  return typeof cfi === 'string' && /^epubcfi\([^()]{1,1024}\)$/.test(cfi);
}

export function classifyAnchorQuality(params: {
  cfi: string | null | undefined;
  chapterRef: string | null | undefined;
  selectedText: string | null | undefined;
}): AnchorQuality {
  if (!cfiOk(params.cfi)) return 'unanchored';
  const text = (params.selectedText ?? '').trim();
  if (text.length < 10 || !params.chapterRef) return 'weak';
  return 'exact';
}

export function buildReanchorReport(annotations: PreviewAnnotation[]): ReanchorReport {
  const report: ReanchorReport = { exact: 0, weak: 0, unanchored: 0 };
  for (const annotation of annotations) {
    if (annotation.anchorQuality === 'exact') report.exact += 1;
    else if (annotation.anchorQuality === 'weak') report.weak += 1;
    else report.unanchored += 1;
  }
  return report;
}

interface CurrentAnnotations {
  highlights: Set<string>;
  comments: Set<string>;
  bookmarks: Set<string>;
}

function currentAnchorKeys(state: InterchangeState): CurrentAnnotations {
  const keyFn =
    (kind: 'highlight' | 'bookmark' | 'comment') =>
    (params: {
      cfi: string | null | undefined;
      selectedText: string | null | undefined;
      chapterRef: string | null | undefined;
      body?: string | null;
    }) =>
      anchorIdentityKey({ kind, ...params });

  const highlights = new Set(
    state.highlights.map((h) =>
      keyFn('highlight')({
        cfi: h.cfiRange,
        selectedText: h.selectedText,
        chapterRef: h.chapterRef,
      }),
    ),
  );
  const comments = new Set(
    state.comments.map((c) =>
      keyFn('comment')({
        cfi: c.cfiRange,
        selectedText: c.selectedText,
        chapterRef: c.chapterRef,
        body: c.body,
      }),
    ),
  );
  const bookmarks = new Set(
    state.bookmarks.map((b) =>
      keyFn('bookmark')({
        cfi: b.locator.cfi,
        selectedText: b.locator.selectedText,
        chapterRef: b.locator.chapterRef,
      }),
    ),
  );
  return { highlights, comments, bookmarks };
}

function progressStatus(
  incoming: PortabilityPublicationItem['progress'],
  current: ReadinessBookState['progress'],
): PreviewPublication['progressStatus'] {
  if (!incoming) return 'skip';
  if (!current) return 'new';
  if (
    current.progressPercent === incoming.progressPercent &&
    current.updatedAt === incoming.updatedAt
  ) {
    return 'identical';
  }
  return 'update';
}

function analyzePublication(
  item: PortabilityPublicationItem,
  current: ReadinessBookState | null,
): PreviewPublication {
  const state = current ?? { highlights: [], comments: [], bookmarks: [] };
  const anchorKeys = currentAnchorKeys(state);
  const incomingState = interchangeDocumentToState(item.annotations);

  // Merge locator-less orphan entities (unanchored receipts) so they are
  // counted and reported — they cannot be represented in the W3C target.
  if (item.orphans) {
    for (const h of item.orphans.highlights) {
      incomingState.highlights.push({
        id: h.id,
        chapterRef: null,
        cfiRange: null,
        selectedText: '',
        note: h.note,
        color: h.color,
        createdAt: h.createdAt,
        updatedAt: h.updatedAt,
      });
    }
    for (const b of item.orphans.bookmarks) {
      incomingState.bookmarks.push({
        id: b.id,
        locator: { cfi: '', chapterRef: undefined, selectedText: undefined },
        label: b.label,
        createdAt: b.createdAt,
      });
    }
    for (const c of item.orphans.comments) {
      incomingState.comments.push({
        id: c.id,
        displayName: '',
        isOwn: true,
        chapterRef: null,
        cfiRange: null,
        selectedText: null,
        body: c.body,
        status: c.status as 'open' | 'resolved' | 'deleted',
        visibility: c.visibility as 'shared' | 'internal' | 'resolved',
        parentCommentId: c.parentCommentId,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        resolvedAt: c.resolvedAt,
      });
    }
  }

  const annotations: PreviewAnnotation[] = [];
  const push = (
    kind: PreviewAnnotation['kind'],
    sourceId: string,
    params: {
      cfi: string | null | undefined;
      selectedText: string | null | undefined;
      chapterRef: string | null | undefined;
      body?: string | null;
    },
  ) => {
    const key = anchorIdentityKey({ kind, ...params });
    const anchors =
      kind === 'highlight'
        ? anchorKeys.highlights
        : kind === 'comment'
          ? anchorKeys.comments
          : anchorKeys.bookmarks;
    const status: PreviewAnnotation['status'] = anchors.has(key) ? 'duplicate' : 'new';
    annotations.push({
      kind,
      sourceId,
      targetId: '', // assigned during planning (needs async UUID)
      anchorQuality: classifyAnchorQuality(params),
      status,
    });
  };

  for (const h of incomingState.highlights) {
    push('highlight', h.id, {
      cfi: h.cfiRange,
      selectedText: h.selectedText,
      chapterRef: h.chapterRef,
    });
  }
  for (const b of incomingState.bookmarks) {
    push('bookmark', b.id, {
      cfi: b.locator.cfi,
      selectedText: b.locator.selectedText,
      chapterRef: b.locator.chapterRef,
    });
  }
  for (const c of incomingState.comments) {
    push('comment', c.id, {
      cfi: c.cfiRange,
      selectedText: c.selectedText,
      chapterRef: c.chapterRef,
      body: c.body,
    });
  }

  // Sources that exactly match an existing entity id are conflicts (same id,
  // different payload) rather than plain duplicates.
  const existingIds = new Set<string>([
    ...state.highlights.map((h) => h.id),
    ...state.comments.map((c) => c.id),
    ...state.bookmarks.map((b) => b.id),
  ]);
  for (const annotation of annotations) {
    if (existingIds.has(annotation.sourceId) && annotation.status === 'new') {
      annotation.status = 'conflict';
    }
  }

  return {
    bookId: item.bookId,
    title: item.title,
    progressStatus: progressStatus(item.progress, current?.progress ?? null),
    currentProgressRevision: current?.progress?.revision ?? 0,
    annotations,
    reanchorReport: buildReanchorReport(annotations),
  };
}

/**
 * Validate and analyze an envelope against the current library state. Pure:
 * returns a preview, never mutates anything.
 */
export function analyzeImport(
  text: string,
  currentByBook: Record<string, ReadinessBookState | null>,
): PortabilityPreview {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON: not a portability archive');
  }
  const envelope = PortabilityEnvelopeSchema.parse(input);

  const publications: PreviewPublication[] = [];
  const missingBooks: Array<{ bookId: string; title: string }> = [];
  for (const item of envelope.items) {
    if (item.type !== 'publication') continue;
    // A book absent from the current library cannot be imported into; it is
    // reported as skipped and never scheduled for writes.
    if (!Object.prototype.hasOwnProperty.call(currentByBook, item.bookId)) {
      missingBooks.push({ bookId: item.bookId, title: item.title });
      continue;
    }
    publications.push(analyzePublication(item, currentByBook[item.bookId] ?? null));
  }

  const preferencesItem = envelope.items.find(
    (i): i is Extract<PortabilityItem, { type: 'preferences' }> => i.type === 'preferences',
  );
  const preferences = preferencesItem ? { present: true, identical: false } : null;

  const totalAnnotations = publications.reduce((n, p) => n + p.annotations.length, 0);
  const newAnnotations = publications.reduce(
    (n, p) => n + p.annotations.filter((a) => a.status === 'new').length,
    0,
  );
  const duplicateAnnotations = publications.reduce(
    (n, p) => n + p.annotations.filter((a) => a.status === 'duplicate').length,
    0,
  );
  const conflictAnnotations = publications.reduce(
    (n, p) => n + p.annotations.filter((a) => a.status === 'conflict').length,
    0,
  );
  const skippedBooks = missingBooks.length;

  return {
    envelope,
    scope: envelope.scope,
    publications,
    missingBooks,
    preferences,
    summary: {
      totalAnnotations,
      newAnnotations,
      duplicateAnnotations,
      conflictAnnotations,
      books: publications.length,
      skippedBooks,
    },
  };
}
