/**
 * In-memory mirror of the worker's sync-facing API surface. It reproduces the
 * *behavioral contract* of the D1-backed Hono routes for annotations, comments,
 * bookmarks and progress — including mutation_id idempotency, progress
 * revision conflicts, and soft-delete tombstones — so the real client sync
 * code runs against it unchanged.
 *
 * Documented deviations from the real worker (none affect the contract under
 * test):
 * - D1 transactions/optimistic UPDATE ... WHERE revision = ? are simulated by
 *   an equivalent synchronous state transition.
 * - Auth (readerAuth) and tenant isolation are handled by the transport
 *   adapter (bearer presence) and by the server's single-user book scope.
 * - Audit logging, FTS, notifications and locator parsing are omitted.
 * - IDs are deterministic counters instead of crypto.randomUUID().
 */

import { errorBody } from './server-utils';
import {
  createBookmark,
  createComment,
  createHighlight,
  deleteBookmark,
  deleteComment,
  deleteHighlight,
  patchComment,
  patchHighlight,
} from './server-stores';
import { getProgress as readProgress, putProgress } from './server-progress';
import type {
  ApplyRequest,
  ApplyResult,
  RemoteAction,
  ServerBookmarkRow,
  ServerCommentRow,
  ServerHighlightRow,
  ServerProgressRow,
  ServerSnapshot,
} from './types';

export type { ApplyRequest, ApplyResult } from './types';

export class InMemorySyncServer {
  highlights = new Map<string, ServerHighlightRow>();

  comments = new Map<string, ServerCommentRow>();

  bookmarks = new Map<string, ServerBookmarkRow>();

  progress: ServerProgressRow | null = null;

  /** mirror of `reading_progress_mutations` (book + user scoped here) */
  progressMutations = new Map<string, ServerProgressRow>();

  /** Optional hook invoked right before a mutation is applied (race tests). */
  beforeApply: ((path: string) => void) | null = null;

  private counter = 0;

  nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  applyRequest(req: ApplyRequest): ApplyResult {
    const { method, path } = req;
    const highlightMatch = path.match(/^\/api\/books\/([^/]+)\/highlights(?:\/([^/]+))?$/);
    if (highlightMatch) {
      const bookId = highlightMatch[1] ?? '';
      const id = highlightMatch[2] ?? null;
      if (method === 'POST') return createHighlight(this, bookId, req.body);
      if (method === 'PATCH' && id) return patchHighlight(this, id, req.body);
      if (method === 'DELETE' && id) return deleteHighlight(this, id);
    }
    const commentMatch = path.match(/^\/api\/books\/([^/]+)\/comments$/);
    if (commentMatch && method === 'POST') {
      return createComment(this, commentMatch[1] ?? '', req.body);
    }
    const commentPatch = path.match(/^\/api\/comments\/([^/]+)$/);
    if (commentPatch) {
      const id = commentPatch[1] ?? '';
      if (method === 'PATCH') return patchComment(this, id, req.body);
      if (method === 'DELETE') return deleteComment(this, id);
    }
    const bookmarkMatch = path.match(/^\/api\/books\/([^/]+)\/bookmarks(?:\/([^/]+))?$/);
    if (bookmarkMatch) {
      const bookId = bookmarkMatch[1] ?? '';
      const id = bookmarkMatch[2] ?? null;
      if (method === 'POST') return createBookmark(this, bookId, req.body);
      if (method === 'DELETE' && id) return deleteBookmark(this, id);
    }
    if (path.endsWith('/progress')) {
      if (method === 'GET') return readProgress(this);
      if (method === 'PUT') return putProgress(this, req.body);
    }
    return {
      status: 404,
      body: errorBody('Not found', 'NOT_FOUND'),
      committed: false,
      replay: false,
    };
  }

  applyRemote(action: RemoteAction): ApplyResult {
    const body = 'body' in action ? action.body : null;
    switch (action.kind) {
      case 'createHighlight':
        return createHighlight(this, 'book-1', body);
      case 'editHighlight':
        return patchHighlight(this, action.id, body);
      case 'deleteHighlight':
        return deleteHighlight(this, action.id);
      case 'createComment':
        return createComment(this, 'book-1', body);
      case 'editComment':
        return patchComment(this, action.id, body);
      case 'deleteComment':
        return deleteComment(this, action.id);
      case 'createBookmark':
        return createBookmark(this, 'book-1', body);
      case 'deleteBookmark':
        return deleteBookmark(this, action.id);
      case 'putProgress':
        return putProgress(this, body);
    }
  }

  snapshot(): ServerSnapshot {
    return {
      highlights: [...this.highlights.values()],
      comments: [...this.comments.values()],
      bookmarks: [...this.bookmarks.values()],
      progress: this.progress ? { ...this.progress } : null,
      progressMutations: [...this.progressMutations.values()].map((m) => ({
        mutationId: m.mutationId,
        revision: m.revision,
      })),
    };
  }
}
