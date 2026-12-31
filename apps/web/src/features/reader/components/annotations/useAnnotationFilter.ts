import { useMemo } from 'react';
import type { Comment, Highlight } from '../../../../stores';

export interface AnnotationFilterState {
  searchText: string;
  colorFilter: string | null;
  statusFilter: 'all' | 'open' | 'resolved';
  unanchoredOnly: boolean;
}

export const DEFAULT_FILTER_STATE: AnnotationFilterState = {
  searchText: '',
  colorFilter: null,
  statusFilter: 'all',
  unanchoredOnly: false,
};

/**
 * Check if a comment matches the current filter state. Search matches
 * against the comment text content (never rendered as HTML).
 */
function commentMatchesFilter(comment: Comment, filter: AnnotationFilterState): boolean {
  // Status filter
  if (filter.statusFilter === 'open' && comment.status !== 'open') return false;
  if (filter.statusFilter === 'resolved' && comment.status !== 'resolved') return false;

  // Unanchored filter
  if (
    filter.unanchoredOnly &&
    comment.anchorStatus !== 'orphaned' &&
    comment.anchorStatus !== 'needs_review'
  ) {
    return false;
  }

  // Text search — matches comment body text
  if (filter.searchText) {
    const query = filter.searchText.toLowerCase();
    const body = (comment.body ?? '').toLowerCase();
    const selectedText = (comment.selectedText ?? '').toLowerCase();
    const originalSelectedText = (comment.originalSelectedText ?? '').toLowerCase();
    if (
      !body.includes(query) &&
      !selectedText.includes(query) &&
      !originalSelectedText.includes(query)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Check if a highlight matches the current filter state. Search matches
 * against the quoted text and note. Color filter matches the highlight color.
 */
function highlightMatchesFilter(highlight: Highlight, filter: AnnotationFilterState): boolean {
  // Unanchored filter
  if (
    filter.unanchoredOnly &&
    highlight.anchorStatus !== 'orphaned' &&
    highlight.anchorStatus !== 'needs_review'
  ) {
    return false;
  }

  // Color filter
  if (filter.colorFilter && highlight.color !== filter.colorFilter) return false;

  // Text search — matches quoted text and note
  if (filter.searchText) {
    const query = filter.searchText.toLowerCase();
    const quoted = (highlight.selectedText ?? '').toLowerCase();
    const note = (highlight.note ?? '').toLowerCase();
    if (!quoted.includes(query) && !note.includes(query)) return false;
  }

  return true;
}

/**
 * Hook that filters comments and highlights based on search text, color,
 * status, and anchored state. Extracted from CommentsPanel to stay within
 * the 500-line component budget (#1694).
 */
export function useAnnotationFilter(
  comments: Comment[],
  highlights: Highlight[],
  filter: AnnotationFilterState,
): {
  filteredComments: Comment[];
  filteredHighlights: Highlight[];
  openComments: Comment[];
  resolvedComments: Comment[];
  unanchoredComments: Comment[];
} {
  const filteredComments = useMemo(
    () => comments.filter((c) => commentMatchesFilter(c, filter)),
    [comments, filter],
  );

  const filteredHighlights = useMemo(
    () => highlights.filter((h) => highlightMatchesFilter(h, filter)),
    [highlights, filter],
  );

  const openComments = useMemo(
    () => filteredComments.filter((c) => c.status === 'open'),
    [filteredComments],
  );

  const resolvedComments = useMemo(
    () => filteredComments.filter((c) => c.status === 'resolved'),
    [filteredComments],
  );

  const unanchoredComments = useMemo(
    () =>
      filteredComments.filter(
        (c) => c.anchorStatus === 'orphaned' || c.anchorStatus === 'needs_review',
      ),
    [filteredComments],
  );

  return {
    filteredComments,
    filteredHighlights,
    openComments,
    resolvedComments,
    unanchoredComments,
  };
}

/**
 * Extract the set of distinct highlight colors present in the given
 * highlights, for building the color filter UI.
 */
export function extractHighlightColors(highlights: Highlight[]): string[] {
  const colors = new Set<string>();
  for (const h of highlights) {
    if (h.color) colors.add(h.color);
  }
  return [...colors].sort();
}
