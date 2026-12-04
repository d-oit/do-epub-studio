/**
 * Annotation store handlers for the in-memory offline sync server.
 *
 * Each function reproduces the behavioral contract of the D1-backed Hono
 * routes for highlights, comments and bookmarks — including mutation_id
 * idempotency and soft-delete tombstones — operating on the shared mutable
 * store owned by `InMemorySyncServer`.
 */
import { errorBody, sleepNow, str, toCommentDto, toHighlightDto } from './server-utils';
import type { ApplyResult, ServerBookmarkRow, ServerCommentRow, ServerHighlightRow } from './types';

export interface AnnotationStore {
  highlights: Map<string, ServerHighlightRow>;
  comments: Map<string, ServerCommentRow>;
  bookmarks: Map<string, ServerBookmarkRow>;
  nextId(prefix: string): string;
  beforeApply: ((path: string) => void) | null;
}

export function createHighlight(
  store: AnnotationStore,
  bookId: string,
  body: Record<string, unknown> | null,
): ApplyResult {
  const mutationId = str(body, 'mutationId') ?? null;
  let row: ServerHighlightRow | undefined;
  if (mutationId !== null) {
    for (const existing of store.highlights.values()) {
      if (existing.mutationId === mutationId) {
        row = existing;
        break;
      }
    }
    if (row) {
      if (row.bookId !== bookId) {
        return {
          status: 403,
          body: errorBody('Access denied', 'FORBIDDEN'),
          committed: false,
          replay: true,
        };
      }
      return {
        status: 200,
        body: { ok: true, data: toHighlightDto(row) },
        committed: false,
        replay: true,
      };
    }
  }
  const locatorBody = body?.locator;
  // Untrusted JSON boundary: only treat object-valued locators as field
  // sources; anything else yields the same empty result str() would give.
  const locator =
    locatorBody !== null && typeof locatorBody === 'object'
      ? (locatorBody as Record<string, unknown>)
      : {};
  store.beforeApply?.(`/api/books/${bookId}/highlights`);
  row = {
    id: store.nextId('srv-hl'),
    bookId,
    userEmail: 'reader@example.com',
    mutationId,
    chapterRef: str(locator, 'chapterRef') ?? null,
    cfiRange: str(locator, 'cfi') ?? null,
    selectedText: str(locator, 'selectedText') ?? '',
    note: str(body, 'note') ?? null,
    color: str(body, 'color') ?? '#ffff00',
    createdAt: sleepNow(),
    updatedAt: sleepNow(),
  };
  store.highlights.set(row.id, row);
  return {
    status: 201,
    body: { ok: true, data: toHighlightDto(row) },
    committed: true,
    replay: false,
  };
}

export function patchHighlight(
  store: AnnotationStore,
  id: string,
  body: Record<string, unknown> | null,
): ApplyResult {
  const row = store.highlights.get(id);
  if (!row)
    return {
      status: 404,
      body: errorBody('Highlight', 'NOT_FOUND'),
      committed: false,
      replay: false,
    };
  const note = str(body, 'note');
  if (note !== undefined) row.note = note;
  const color = str(body, 'color');
  if (color !== undefined) row.color = color;
  row.updatedAt = sleepNow();
  return {
    status: 200,
    body: { ok: true, data: { id, ...body } },
    committed: true,
    replay: false,
  };
}

export function deleteHighlight(store: AnnotationStore, id: string): ApplyResult {
  store.highlights.delete(id);
  return { status: 200, body: { ok: true }, committed: true, replay: false };
}

export function createComment(
  store: AnnotationStore,
  bookId: string,
  body: Record<string, unknown> | null,
): ApplyResult {
  const mutationId = str(body, 'mutationId') ?? null;
  let row: ServerCommentRow | undefined;
  if (mutationId !== null) {
    for (const existing of store.comments.values()) {
      if (existing.mutationId === mutationId) {
        row = existing;
        break;
      }
    }
    if (row) {
      if (row.bookId !== bookId) {
        return {
          status: 403,
          body: errorBody('Access denied', 'FORBIDDEN'),
          committed: false,
          replay: true,
        };
      }
      return {
        status: 200,
        body: { ok: true, data: toCommentDto(row) },
        committed: false,
        replay: true,
      };
    }
  }
  const locatorBody = body?.locator;
  const locator =
    locatorBody !== null && typeof locatorBody === 'object'
      ? (locatorBody as Record<string, unknown>)
      : {};
  store.beforeApply?.(`/api/books/${bookId}/comments`);
  row = {
    id: store.nextId('srv-cm'),
    bookId,
    userEmail: 'reader@example.com',
    mutationId,
    chapterRef: str(locator, 'chapterRef') ?? null,
    cfiRange: str(locator, 'cfi') ?? null,
    selectedText: str(locator, 'selectedText') ?? null,
    body: str(body, 'body') ?? '',
    visibility: str(body, 'visibility') ?? 'shared',
    status: 'open',
    parentCommentId: null,
    createdAt: sleepNow(),
    updatedAt: sleepNow(),
    resolvedAt: null,
  };
  store.comments.set(row.id, row);
  return {
    status: 201,
    body: { ok: true, data: toCommentDto(row) },
    committed: true,
    replay: false,
  };
}

export function patchComment(
  store: AnnotationStore,
  id: string,
  body: Record<string, unknown> | null,
): ApplyResult {
  const row = store.comments.get(id);
  if (!row)
    return {
      status: 404,
      body: errorBody('Comment', 'NOT_FOUND'),
      committed: false,
      replay: false,
    };
  const nextBody = str(body, 'body');
  if (nextBody !== undefined) row.body = nextBody;
  const status = str(body, 'status');
  if (status !== undefined) row.status = status;
  const visibility = str(body, 'visibility');
  if (visibility !== undefined) row.visibility = visibility;
  row.updatedAt = sleepNow();
  if (row.status === 'resolved' && !row.resolvedAt) row.resolvedAt = sleepNow();
  return {
    status: 200,
    body: { ok: true, data: { id, ...body } },
    committed: true,
    replay: false,
  };
}

export function deleteComment(store: AnnotationStore, id: string): ApplyResult {
  const row = store.comments.get(id);
  if (!row)
    return {
      status: 404,
      body: errorBody('Comment', 'NOT_FOUND'),
      committed: false,
      replay: false,
    };
  row.status = 'deleted';
  row.updatedAt = sleepNow();
  return { status: 200, body: { ok: true }, committed: true, replay: false };
}

export function createBookmark(
  store: AnnotationStore,
  bookId: string,
  body: Record<string, unknown> | null,
): ApplyResult {
  const mutationId = str(body, 'mutationId') ?? null;
  let row: ServerBookmarkRow | undefined;
  if (mutationId !== null) {
    for (const existing of store.bookmarks.values()) {
      if (existing.mutationId === mutationId) {
        row = existing;
        break;
      }
    }
    if (row) {
      if (row.bookId !== bookId) {
        return {
          status: 403,
          body: errorBody('Access denied', 'FORBIDDEN'),
          committed: false,
          replay: true,
        };
      }
      return { status: 200, body: { ok: true, data: row }, committed: false, replay: true };
    }
  }
  const locatorBody = body?.locator;
  const locatorRaw =
    locatorBody !== null && typeof locatorBody === 'object'
      ? (locatorBody as Record<string, unknown>)
      : {};
  store.beforeApply?.(`/api/books/${bookId}/bookmarks`);
  row = {
    id: store.nextId('srv-bm'),
    bookId,
    userEmail: 'reader@example.com',
    mutationId,
    locator: {
      cfi: str(locatorRaw, 'cfi') ?? '',
      ...(str(locatorRaw, 'chapterRef') !== undefined
        ? { chapterRef: str(locatorRaw, 'chapterRef') ?? '' }
        : {}),
    },
    label: str(body, 'label') ?? '',
    createdAt: sleepNow(),
  };
  store.bookmarks.set(row.id, row);
  return { status: 201, body: { ok: true, data: row }, committed: true, replay: false };
}

export function deleteBookmark(store: AnnotationStore, id: string): ApplyResult {
  store.bookmarks.delete(id);
  return { status: 200, body: { ok: true }, committed: true, replay: false };
}
