import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Comment } from '../../../../stores';
import { DEFAULT_FILTER_STATE, useAnnotationFilter } from './useAnnotationFilter';

const orphanedComment: Comment = {
  id: 'comment-unanchored',
  body: 'Comment on deleted text',
  displayName: 'user',
  isOwn: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  status: 'open',
  visibility: 'shared',
  parentCommentId: null,
  resolvedAt: null,
  chapterRef: 'chapter-1',
  cfiRange: null,
  selectedText: null,
  originalSelectedText: 'Preserved quote from previous revision',
  anchorStatus: 'orphaned',
  revisionId: 'rev-target-1234',
  replies: [],
};

describe('useAnnotationFilter', () => {
  it('matches search against originalSelectedText for orphaned comments', () => {
    const { result } = renderHook(() =>
      useAnnotationFilter([orphanedComment], [], {
        ...DEFAULT_FILTER_STATE,
        searchText: 'preserved quote',
      }),
    );

    expect(result.current.filteredComments).toHaveLength(1);
  });
});
