import { create } from 'zustand';
import { useAuthStore } from './auth';
import type {
  ConflictRecord,
  ConflictResolutionResult,
  ConflictResolutionStrategy,
} from '../lib/offline/conflict-resolution';
import type { AnnotationLocator } from '@do-epub-studio/shared';
import type { RenditionItem } from '@do-epub-studio/reader-core';
import type { AnnotationInterchangeDocument } from '@do-epub-studio/schema';
import type { FeedbackItem } from '../lib/api/feedback';

export type PageDirection = 'ltr' | 'rtl' | 'default';
export type WritingMode = 'horizontal-tb' | 'vertical-rl' | 'vertical-lr';
export type ReaderPanel =
  | 'toc'
  | 'settings'
  | 'comments'
  | 'bookmarks'
  | 'info'
  | 'search'
  | 'export'
  | 'fl-controls'
  | 'notifications'
  | null;
export type ReaderSpread = 'auto' | 'none' | 'both';
/** Discrete zoom steps for fixed-layout EPUBs. 1.0 = 100%. */
export type ReaderZoom = 0.5 | 0.75 | 1.0 | 1.25 | 1.5 | 2.0;

export interface ReadingProgress {
  locator: AnnotationLocator | null;
  progressPercent: number;
  updatedAt: string | null;
  revision?: number;
}

export interface Bookmark {
  id: string;
  locator: AnnotationLocator;
  label: string | null;
  createdAt: string;
}

export interface Highlight {
  id: string;
  chapterRef: string | null;
  cfiRange: string | null;
  selectedText: string;
  note: string | null;
  color: string;
  createdAt: string;
  updatedAt: string;
  syncState?: 'pending' | 'failed';
  syncError?: string;
  anchorStatus?: 'anchored' | 'migrated' | 'orphaned' | 'needs_review';
  confidence?: number;
  migrationOutcome?: string;
  revisionId?: string;
  originalCfi?: string;
  originalChapterRef?: string;
  originalSelectedText?: string;
}

export interface Comment {
  id: string;
  displayName: string;
  isOwn: boolean;
  chapterRef: string | null;
  cfiRange: string | null;
  selectedText: string | null;
  body: string;
  status: 'open' | 'resolved' | 'deleted';
  visibility: 'shared' | 'internal' | 'resolved';
  parentCommentId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  replies?: Comment[];
  syncState?: 'pending' | 'failed';
  syncError?: string;
  anchorStatus?: 'anchored' | 'migrated' | 'orphaned' | 'needs_review';
  confidence?: number;
  migrationOutcome?: string;
  revisionId?: string;
  originalCfi?: string;
  originalChapterRef?: string;
  originalSelectedText?: string;
}

interface ReaderState {
  progress: ReadingProgress;
  /**
   * True once the reader's initial progress load (server or offline cache)
   * has settled. Relocation events before that are the programmatic first
   * display of the book, and persisting them would overwrite the stored last
   * position with the book's start — the offline reload then restores 0%
   * instead of the saved percentage.
   */
  progressRestored: boolean;
  bookmarks: Bookmark[];
  highlights: Highlight[];
  comments: Comment[];
  feedbackItems: FeedbackItem[];
  currentChapter: string | null;
  isLoading: boolean;
  error: string | null;
  isOffline: boolean;
  pendingSyncCount: number;
  permissionStatus: 'valid' | 'invalid' | 'checking';
  bookDirection: PageDirection;
  bookWritingMode: WritingMode;
  isFixedLayout: boolean;
  activePanel: ReaderPanel;
  readerSpread: ReaderSpread;
  readerZoom: ReaderZoom;
  renditions: RenditionItem[];
  activeRendition: RenditionItem | null;
  progressByRendition: Record<string, ReadingProgress>;
  setRenditions: (renditions: RenditionItem[]) => void;
  setActiveRendition: (rendition: RenditionItem | null) => void;
  setProgressForRendition: (renditionId: string, progress: ReadingProgress) => void;
  setProgress: (progress: ReadingProgress) => void;
  setProgressRestored: (restored: boolean) => void;
  addBookmark: (bookmark: Bookmark) => void;
  removeBookmark: (id: string) => void;
  setBookmarks: (bookmarks: Bookmark[]) => void;
  addHighlight: (highlight: Highlight) => void;
  removeHighlight: (id: string) => void;
  setHighlights: (highlights: Highlight[]) => void;
  updateHighlight: (id: string, updates: Partial<Highlight>) => void;
  addComment: (comment: Comment) => void;
  updateComment: (id: string, updates: Partial<Comment>) => void;
  setComments: (comments: Comment[]) => void;
  setFeedbackItems: (items: FeedbackItem[]) => void;
  upsertFeedbackItem: (item: FeedbackItem) => void;
  removeFeedbackItem: (id: string) => void;
  setCurrentChapter: (chapter: string | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setOffline: (offline: boolean) => void;
  setPendingSyncCount: (count: number) => void;
  setPermissionStatus: (status: 'valid' | 'invalid' | 'checking') => void;
  conflicts: ConflictRecord[];
  setConflicts: (conflicts: ConflictRecord[]) => void;
  addConflict: (conflict: ConflictRecord) => void;
  resolveConflict: (
    conflictId: string,
    resolution: 'local' | 'remote',
  ) => ConflictResolutionResult | null;
  clearConflicts: () => void;
  setBookDirection: (direction: PageDirection) => void;
  setBookWritingMode: (writingMode: WritingMode) => void;
  setIsFixedLayout: (isFixedLayout: boolean) => void;
  setReaderSpread: (spread: ReaderSpread) => void;
  setReaderZoom: (zoom: ReaderZoom) => void;
  setActivePanel: (panel: ReaderPanel) => void;
  togglePanel: (panel: ReaderPanel) => void;
  /**
   * GOAP-318: single shared owner of the stored draft interchange document
   * for the active book, so hydration, JSON import, and JSON export can never
   * diverge (each hook instance previously held its own ref). Honored only
   * for the matching bookId; `reset()` clears both on sign-out (S1/GOAP-1002).
   */
  annotationInterchangeDocument: AnnotationInterchangeDocument | null;
  annotationInterchangeBookId: string | null;
  setAnnotationInterchangeDocument: (
    bookId: string,
    document: AnnotationInterchangeDocument | null,
  ) => void;
  reset: () => void;
}

const initialReaderState = {
  progress: { locator: null, progressPercent: 0, updatedAt: null, revision: 0 },
  progressRestored: false,
  bookmarks: [],
  highlights: [],
  comments: [],
  feedbackItems: [],
  currentChapter: null,
  isLoading: false,
  error: null,
  isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
  pendingSyncCount: 0,
  permissionStatus: 'checking' as const,
  bookDirection: 'default' as const,
  bookWritingMode: 'horizontal-tb' as const,
  isFixedLayout: false,
  activePanel: null,
  readerSpread: 'auto' as const,
  readerZoom: 1.0 as const,
  conflicts: [],
  renditions: [],
  activeRendition: null,
  progressByRendition: {},
  annotationInterchangeDocument: null,
  annotationInterchangeBookId: null,
};

/**
 * O(n) single-pass tree rebuild using a Map. Flattens the nested tree via
 * an iterative stack, then reconstructs parent→child relationships in one pass.
 */
function rebuildTree(
  comments: Comment[],
  newComment?: Comment,
  updateId?: string,
  updates?: Partial<Comment>,
): Comment[] {
  // Flatten nested tree iteratively
  const flat: Comment[] = [];
  const stack: Comment[] = [...comments];
  while (stack.length > 0) {
    const c = stack.pop();
    if (!c) break;
    flat.push(c);
    if (c.replies) {
      for (let i = c.replies.length - 1; i >= 0; i--) {
        const reply = c.replies[i];
        if (reply) stack.push(reply);
      }
    }
  }

  if (newComment) flat.push(newComment);

  // Single-pass: create shallow copies and index by id
  const map = new Map<string, Comment>();
  const roots: Comment[] = [];

  for (const c of flat) {
    const copy: Comment =
      c.id === updateId ? { ...c, ...updates, replies: [] } : { ...c, replies: [] };
    map.set(copy.id, copy);
  }

  for (const c of flat) {
    const node = map.get(c.id);
    if (!node) continue;
    if (!c.parentCommentId) {
      roots.push(node);
    } else {
      const parent = map.get(c.parentCommentId);
      if (parent?.replies) {
        parent.replies.push(node);
      } else {
        roots.push(node);
      }
    }
  }

  return roots;
}

/**
 * Sensitive reader state must not outlive the session (S1/GOAP-1002). The
 * subscription lives here, not in the auth store, so the dependency edge stays
 * one-way (`reader → auth`) and no import cycle is introduced through the API
 * client graph.
 */
// `?.` because tests replace the auth store with a partial double; zustand's
// real store always exposes `subscribe`.
useAuthStore.subscribe?.((state, previousState) => {
  if (previousState.isAuthenticated && !state.isAuthenticated) {
    useReaderStore.getState().reset();
  }
});

export const useReaderStore = create<ReaderState>((set) => ({
  ...initialReaderState,
  reset: () => set(initialReaderState),
  setConflicts: (conflicts) => set({ conflicts }),
  addConflict: (conflict) =>
    set((state) => ({
      conflicts: state.conflicts.some((c) => c.id === conflict.id)
        ? state.conflicts.map((c) => (c.id === conflict.id ? conflict : c))
        : [...state.conflicts, conflict],
    })),
  resolveConflict: (conflictId, resolution) => {
    const state = useReaderStore.getState();
    const conflict = state.conflicts.find((c) => c.id === conflictId);
    if (!conflict || conflict.resolved) return null;

    const result: ConflictResolutionResult = {
      resolved: true,
      // Literal (not the enum value) so this shell-loaded store never pulls
      // the conflict-resolution runtime + IndexedDB layer into the initial
      // bundle (ADR-107 §3). 'resolves conflict' in reader-store.test.ts pins
      // the value against the real enum and fails on drift.
      strategy: 'manual' as ConflictResolutionStrategy,
      winner: resolution,
      merged: resolution === 'local' ? conflict.localVersion : conflict.remoteVersion,
    };

    set((s) => ({
      conflicts: s.conflicts.map((c) =>
        c.id === conflictId ? { ...c, resolved: true, resolution, resolvedAt: Date.now() } : c,
      ),
    }));

    return result;
  },
  clearConflicts: () => set({ conflicts: [] }),
  setProgress: (progress) =>
    set((state) => {
      const activeId = state.activeRendition?.fullPath ?? state.activeRendition?.id;
      return {
        progress,
        progressByRendition: activeId
          ? { ...state.progressByRendition, [activeId]: progress }
          : state.progressByRendition,
      };
    }),
  setRenditions: (renditions) => set({ renditions }),
  setActiveRendition: (rendition) =>
    set((state) => {
      const targetId = rendition?.fullPath ?? rendition?.id;
      const prevId = state.activeRendition?.fullPath ?? state.activeRendition?.id;
      const nextByRendition = prevId
        ? { ...state.progressByRendition, [prevId]: state.progress }
        : { ...state.progressByRendition };
      if (!prevId || prevId === targetId) {
        if (targetId && !nextByRendition[targetId]) {
          nextByRendition[targetId] = state.progress;
        }
        return {
          activeRendition: rendition,
          progressByRendition: nextByRendition,
        };
      }
      const targetProgress =
        targetId && nextByRendition[targetId]
          ? nextByRendition[targetId]
          : { locator: null, progressPercent: 0, updatedAt: null, revision: 0 };
      return {
        activeRendition: rendition,
        progress: targetProgress,
        progressByRendition: nextByRendition,
      };
    }),
  setProgressForRendition: (renditionId, progress) =>
    set((state) => ({
      progressByRendition: { ...state.progressByRendition, [renditionId]: progress },
    })),
  setProgressRestored: (restored) => set({ progressRestored: restored }),
  addBookmark: (bookmark) => set((state) => ({ bookmarks: [bookmark, ...state.bookmarks] })),
  removeBookmark: (id) =>
    set((state) => ({ bookmarks: state.bookmarks.filter((b) => b.id !== id) })),
  setBookmarks: (bookmarks) => set({ bookmarks }),
  addHighlight: (highlight) =>
    set((state) => ({
      highlights: [highlight, ...state.highlights.filter((h) => h.id !== highlight.id)],
    })),
  removeHighlight: (id) =>
    set((state) => ({ highlights: state.highlights.filter((h) => h.id !== id) })),
  setHighlights: (highlights) => set({ highlights }),
  updateHighlight: (id, updates) =>
    set((state) => ({
      highlights: state.highlights.map((h) => (h.id === id ? { ...h, ...updates } : h)),
    })),
  addComment: (comment) =>
    set((state) => {
      const filtered = state.comments.filter((c) => c.id !== comment.id);
      if (!comment.parentCommentId) {
        return { comments: [...filtered, comment] };
      }

      const allComments = rebuildTree(filtered, comment);
      return { comments: allComments };
    }),
  updateComment: (id, updates) =>
    set((state) => {
      const allComments = rebuildTree(state.comments, undefined, id, updates);
      return { comments: allComments };
    }),
  setComments: (comments) => set({ comments }),
  setFeedbackItems: (items) => set({ feedbackItems: items }),
  upsertFeedbackItem: (item) =>
    set((state) => {
      const rest = state.feedbackItems.filter((f) => f.id !== item.id);
      return { feedbackItems: [...rest, item] };
    }),
  removeFeedbackItem: (id) =>
    set((state) => ({ feedbackItems: state.feedbackItems.filter((f) => f.id !== id) })),
  setCurrentChapter: (chapter) => set({ currentChapter: chapter }),
  setLoading: (loading) => set({ isLoading: loading }),
  setError: (error) => set({ error }),
  setOffline: (offline) => set({ isOffline: offline }),
  setPendingSyncCount: (count) => set({ pendingSyncCount: count }),
  setPermissionStatus: (status) => set({ permissionStatus: status }),
  setBookDirection: (direction) => set({ bookDirection: direction }),
  setBookWritingMode: (writingMode) => set({ bookWritingMode: writingMode }),
  setIsFixedLayout: (isFixedLayout) => set({ isFixedLayout }),
  setReaderSpread: (readerSpread) => set({ readerSpread }),
  setReaderZoom: (readerZoom) => set({ readerZoom }),
  setActivePanel: (panel) => set({ activePanel: panel }),
  togglePanel: (panel) =>
    set((state) => ({ activePanel: state.activePanel === panel ? null : panel })),
  setAnnotationInterchangeDocument: (bookId, document) =>
    set({ annotationInterchangeBookId: bookId, annotationInterchangeDocument: document }),
}));
