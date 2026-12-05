import type { PortabilityPublicationItem } from '@do-epub-studio/schema';
import { interchangeDocumentToState } from '../../features/reader/lib/annotation-interchange';
import type { PortabilityPreview } from './preview-types';
import { importMutationId } from './identity';

export interface ImportEntityOperation {
  kind: 'highlight' | 'bookmark' | 'comment' | 'progress';
  bookId: string;
  sourceId: string;
  targetId: string;
  mutationId: string;
  /** API payload (create endpoints accept `mutationId` for idempotency). */
  payload: Record<string, unknown>;
}

export interface ImportPlan {
  operations: ImportEntityOperation[];
  perBook: Record<string, { annotations: number; progress: boolean }>;
}

/**
 * Build the explicit operation plan for a confirmed preview. IDs are remapped
 * to deterministic v5 UUIDs derived from the envelope id + source id, so
 * re-importing the same archive replays identical ids (idempotent).
 */
export async function planImport(preview: PortabilityPreview): Promise<ImportPlan> {
  const operations: ImportEntityOperation[] = [];
  const perBook: ImportPlan['perBook'] = {};
  const envelopeId = preview.envelope.id;

  for (const publication of preview.publications) {
    const bookOps: { annotations: number; progress: boolean } = { annotations: 0, progress: false };
    const item = preview.envelope.items.find(
      (i): i is PortabilityPublicationItem =>
        i.type === 'publication' && i.bookId === publication.bookId,
    );
    if (!item) continue;
    const state = interchangeDocumentToState(item.annotations);

    for (const annotation of publication.annotations) {
      if (annotation.status !== 'new') continue;
      const mutationId = await importMutationId(
        envelopeId,
        `${publication.bookId}:${annotation.sourceId}`,
      );
      const targetId = await importMutationId(
        envelopeId,
        `entity:${publication.bookId}:${annotation.sourceId}`,
      );
      annotation.targetId = targetId;
      const source =
        state.highlights.find((h) => h.id === annotation.sourceId) ??
        state.comments.find((c) => c.id === annotation.sourceId) ??
        state.bookmarks.find((b) => b.id === annotation.sourceId);
      if (!source) continue;

      // Locator-less orphans cannot be created through the API (create
      // endpoints require a full multi-signal locator); they are reported
      // as unanchored and left for the reader's re-anchor flow.
      const hasCfi =
        annotation.kind === 'bookmark'
          ? Boolean((source as (typeof state.bookmarks)[number]).locator?.cfi)
          : Boolean((source as (typeof state.highlights)[number]).cfiRange);
      if (!hasCfi) continue;
      let payload: Record<string, unknown>;
      if (annotation.kind === 'highlight') {
        const h = source as (typeof state.highlights)[number];
        payload = {
          mutationId,
          locator: {
            chapterRef: h.chapterRef,
            cfi: h.cfiRange,
            selectedText: h.selectedText,
          },
          note: h.note ?? undefined,
          color: h.color,
        };
      } else if (annotation.kind === 'comment') {
        const c = source as (typeof state.comments)[number];
        payload = {
          mutationId,
          locator: {
            chapterRef: c.chapterRef,
            cfi: c.cfiRange,
            selectedText: c.selectedText,
          },
          body: c.body,
          visibility: c.visibility === 'resolved' ? 'shared' : c.visibility,
          parentCommentId: c.parentCommentId ?? undefined,
        };
      } else {
        const b = source as (typeof state.bookmarks)[number];
        payload = {
          mutationId,
          locator: {
            cfi: b.locator.cfi,
            chapterRef: b.locator.chapterRef,
            selectedText: b.locator.selectedText,
          },
          label: b.label ?? undefined,
        };
      }
      operations.push({
        kind: annotation.kind,
        bookId: publication.bookId,
        sourceId: annotation.sourceId,
        targetId,
        mutationId,
        payload,
      });
      bookOps.annotations += 1;
    }

    if (
      item.progress &&
      publication.progressStatus !== 'skip' &&
      publication.progressStatus !== 'identical'
    ) {
      const mutationId = await importMutationId(envelopeId, `progress:${publication.bookId}`);
      operations.push({
        kind: 'progress',
        bookId: publication.bookId,
        sourceId: 'progress',
        targetId: '',
        mutationId,
        payload: {
          mutationId,
          // The worker's progress endpoint rejects writes whose baseRevision is
          // stale; use the revision observed at analysis time (0 when the book
          // has no progress yet) so updates don't 409 mid-import.
          baseRevision: publication.currentProgressRevision,
          locator: item.progress.locator ?? {},
          progressPercent: item.progress.progressPercent,
        },
      });
      bookOps.progress = true;
    }

    perBook[publication.bookId] = bookOps;
  }

  return { operations, perBook };
}
