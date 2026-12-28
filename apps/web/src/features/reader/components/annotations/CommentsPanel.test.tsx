import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommentsPanel } from './CommentsPanel';
import type { Comment, Highlight } from '../../../../stores';
import { defined } from '../../../../__tests__/helpers';

// Mock useTranslation hook
vi.mock('../../../../hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const mockComments: Comment[] = [
  {
    id: 'comment-1',
    body: 'First comment',
    displayName: 'user',
    isOwn: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'open',
    visibility: 'shared',
    parentCommentId: null,
    resolvedAt: null,
    chapterRef: 'chapter-1',
    cfiRange: 'epubcfi(/6/4!/2/2)',
    selectedText: 'Selected text for comment',
    replies: [],
  },
  {
    id: 'comment-2',
    body: 'Resolved comment',
    displayName: 'user',
    isOwn: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'resolved',
    visibility: 'shared',
    parentCommentId: null,
    resolvedAt: new Date().toISOString(),
    chapterRef: 'chapter-2',
    cfiRange: 'epubcfi(/6/4!/2/4)',
    selectedText: 'Resolved text',
    replies: [],
  },
];

const mockHighlights: Highlight[] = [
  {
    id: 'highlight-1',
    color: '#ffff00',
    chapterRef: 'chapter-1',
    cfiRange: 'epubcfi(/6/4!/2/2)',
    selectedText: 'Highlighted text',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    note: 'A note',
  },
  {
    id: 'highlight-2',
    color: '#90EE90',
    chapterRef: 'chapter-2',
    cfiRange: 'epubcfi(/6/4!/2/4)',
    selectedText: 'Another highlight',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    note: null,
  },
];

describe('CommentsPanel', () => {
  const mockOnClose = vi.fn();
  const mockOnResolveComment = vi.fn();
  const mockOnReplyToComment = vi.fn();
  const mockOnEditComment = vi.fn();
  const mockOnDeleteComment = vi.fn();
  const mockOnEditHighlight = vi.fn();
  const mockOnDeleteHighlight = vi.fn();
  const mockOnNavigateToAnnotation = vi.fn();

  const defaultProps = {
    isOpen: true,
    onClose: mockOnClose,
    comments: mockComments,
    highlights: mockHighlights,
    onResolveComment: mockOnResolveComment,
    onReplyToComment: mockOnReplyToComment,
    onEditComment: mockOnEditComment,
    onDeleteComment: mockOnDeleteComment,
    onEditHighlight: mockOnEditHighlight,
    onDeleteHighlight: mockOnDeleteHighlight,
    onNavigateToAnnotation: mockOnNavigateToAnnotation,
    currentChapter: 'chapter-1',
    locale: 'en' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('rendering', () => {
    it('does not render when isOpen is false', () => {
      render(<CommentsPanel {...defaultProps} isOpen={false} />);

      expect(screen.queryByText('annotation.comment')).not.toBeInTheDocument();
    });

    it('renders panel header when open', () => {
      render(<CommentsPanel {...defaultProps} />);

      // Look for the heading in the panel
      const headings = screen.getAllByRole('heading');
      expect(headings.length).toBeGreaterThan(0);
    });

    it('renders close button', () => {
      render(<CommentsPanel {...defaultProps} />);

      expect(screen.getByRole('button', { name: 'a11y.close' })).toBeInTheDocument();
    });

    it('layers above the reader toolbar so the title row and close button stay clickable (F2)', () => {
      render(<CommentsPanel {...defaultProps} />);

      const panel = screen.getByRole('dialog');
      expect(panel).toHaveClass('z-50');
      expect(panel).not.toHaveClass('z-40');
    });

    it('renders tabs for comments and highlights', () => {
      render(<CommentsPanel {...defaultProps} />);

      expect(screen.getByRole('tab', { name: /annotation.comment/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /annotation.highlight/ })).toBeInTheDocument();
    });
  });

  describe('tabs', () => {
    it('shows comments tab by default', () => {
      render(<CommentsPanel {...defaultProps} />);

      // Should show open comments section
      expect(screen.getByText('comment.status.open')).toBeInTheDocument();
    });

    it('switches to highlights tab when clicked', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);

      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));

      // Should show highlight items
      expect(screen.getByText('Highlighted text')).toBeInTheDocument();
    });

    it('navigates between tabs using keyboard arrow keys', () => {
      render(<CommentsPanel {...defaultProps} />);
      const commentsTab = screen.getByRole('tab', { name: /annotation.comment/ });

      // ArrowRight switches to highlights tab
      fireEvent.keyDown(commentsTab, { key: 'ArrowRight' });
      expect(screen.getByRole('tab', { name: /annotation.highlight/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(screen.getByText('Highlighted text')).toBeInTheDocument();
    });

    it('shows comment count in tab', () => {
      render(<CommentsPanel {...defaultProps} />);

      // One open comment
      expect(screen.getByRole('tab', { name: /annotation.comment \(1\)/ })).toBeInTheDocument();
    });

    it('shows highlight count in tab', () => {
      render(<CommentsPanel {...defaultProps} />);

      expect(screen.getByRole('tab', { name: /annotation.highlight \(2\)/ })).toBeInTheDocument();
    });
  });

  describe('comments tab', () => {
    it('renders open comments', () => {
      render(<CommentsPanel {...defaultProps} />);

      expect(screen.getByText('First comment')).toBeInTheDocument();
    });

    it('renders resolved comments in separate section', () => {
      render(<CommentsPanel {...defaultProps} />);

      expect(screen.getByText('comment.status.resolved')).toBeInTheDocument();
      expect(screen.getByText('Resolved comment')).toBeInTheDocument();
    });

    it('shows empty message when no comments', () => {
      render(<CommentsPanel {...defaultProps} comments={[]} />);

      expect(screen.getByText('comment.noComments')).toBeInTheDocument();
    });

    it('displays selected text as quote', () => {
      render(<CommentsPanel {...defaultProps} />);

      expect(screen.getByText(/Selected text for comment/)).toBeInTheDocument();
    });

    it('calls onClose when close button is clicked', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);

      // Find the close button (SVG icon button in header)
      const closeButton = screen.getByRole('button', { name: 'a11y.close' });
      await user.click(closeButton);

      expect(mockOnClose).toHaveBeenCalled();
    });
  });

  describe('highlights tab', () => {
    it('renders highlights', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);

      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));

      expect(screen.getByText('Highlighted text')).toBeInTheDocument();
      expect(screen.getByText('Another highlight')).toBeInTheDocument();
    });

    it('shows empty message when no highlights', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} highlights={[]} />);

      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));

      expect(screen.getByText('highlight.noHighlights')).toBeInTheDocument();
    });

    it('shows note when present', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);

      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));

      expect(screen.getByText('A note')).toBeInTheDocument();
    });
  });

  describe('navigation', () => {
    it('calls onNavigateToAnnotation when clicking quoted text', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);

      await user.click(screen.getByText(/Selected text for comment/));

      expect(mockOnNavigateToAnnotation).toHaveBeenCalledWith('chapter-1', 'epubcfi(/6/4!/2/2)');
    });

    it('calls onNavigateToAnnotation when clicking highlight', async () => {
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);

      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));
      await user.click(screen.getByText('Highlighted text'));

      expect(mockOnNavigateToAnnotation).toHaveBeenCalledWith('chapter-1', 'epubcfi(/6/4!/2/2)');
    });
  });

  describe('current chapter highlighting', () => {
    it('applies active styling to current chapter items', () => {
      render(<CommentsPanel {...defaultProps} />);

      // First comment is in current chapter
      const commentItem = screen.getByText('First comment').closest('div');
      expect(commentItem?.className).toContain('border-accent');
    });

    it('does not apply active styling to other chapter items', () => {
      render(<CommentsPanel {...defaultProps} />);

      // Resolved comment is in different chapter
      const resolvedItem = screen.getByText('Resolved comment').closest('div');
      expect(resolvedItem?.className).not.toContain('border-accent');
    });
  });

  describe('interactions', () => {
    it('closes on Escape key', () => {
      render(<CommentsPanel {...defaultProps} />);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(mockOnClose).toHaveBeenCalled();
    });

    it('does nothing on Escape when closed', () => {
      render(<CommentsPanel {...defaultProps} isOpen={false} />);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(mockOnClose).not.toHaveBeenCalled();
    });

    it('replies to a comment', async () => {
      render(<CommentsPanel {...defaultProps} />);
      const commentEl = screen
        .getByText('First comment')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(commentEl);

      const replyBtns = screen.getAllByText('comment.reply');
      fireEvent.click(defined(replyBtns[0]));

      const textarea = screen.getByPlaceholderText('comment.reply');
      fireEvent.change(textarea, { target: { value: 'My reply text' } });

      const cancelBtn = screen.getByText('annotation.cancel');
      const replyForm = cancelBtn.parentElement as HTMLElement;
      const formSubmitBtn = replyForm.querySelector('button:first-child') as HTMLElement;
      // The reply handler is awaited; flush the microtask inside act so the
      // editor-close state updates do not trip the React warning guard.
      await act(async () => {
        fireEvent.click(formSubmitBtn);
        await Promise.resolve();
      });

      expect(mockOnReplyToComment).toHaveBeenCalledWith('comment-1', 'My reply text');
    });

    it('edits a comment', async () => {
      render(<CommentsPanel {...defaultProps} />);
      const commentEl = screen
        .getByText('First comment')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(commentEl);

      fireEvent.click(screen.getByText('comment.edit'));

      const textarea = screen.getByDisplayValue('First comment');
      fireEvent.change(textarea, { target: { value: 'Updated comment' } });

      const saveBtn = screen.getByText('annotation.save');
      await act(async () => {
        fireEvent.click(saveBtn);
        await Promise.resolve();
      });

      expect(mockOnEditComment).toHaveBeenCalledWith('comment-1', 'Updated comment');
    });

    it('resolves a comment', () => {
      render(<CommentsPanel {...defaultProps} />);
      const commentEl = screen
        .getByText('First comment')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(commentEl);

      fireEvent.click(screen.getByText('comment.resolve'));
      expect(mockOnResolveComment).toHaveBeenCalledWith('comment-1');
    });

    it('deletes a comment', () => {
      render(<CommentsPanel {...defaultProps} />);
      const commentEl = screen
        .getByText('First comment')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(commentEl);

      fireEvent.click(screen.getByText('comment.delete'));
      expect(mockOnDeleteComment).toHaveBeenCalledWith('comment-1');
    });

    it('filters and displays unanchored and needs_review comments preserving original quote', () => {
      const unanchoredComment: Comment = {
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

      render(<CommentsPanel {...defaultProps} comments={[...mockComments, unanchoredComment]} />);

      const filterBtn = screen.getByRole('button', { name: /comment\.unanchoredFilter/i });
      expect(filterBtn).toBeInTheDocument();

      fireEvent.click(filterBtn);

      expect(screen.getByText('Comment on deleted text')).toBeInTheDocument();
      expect(screen.getByText(/Preserved quote from previous revision/i)).toBeInTheDocument();
      expect(screen.getByText('comment.unanchoredBadge')).toBeInTheDocument();
    });
  });

  describe('mutation failures (F7)', () => {
    // mockRejectedValue persists across tests under clearAllMocks; reset the
    // implementations after each failure test so later tests see defaults.
    afterEach(() => {
      mockOnResolveComment.mockReset();
      mockOnReplyToComment.mockReset();
      mockOnEditComment.mockReset();
      mockOnDeleteComment.mockReset();
      mockOnEditHighlight.mockReset();
      mockOnDeleteHighlight.mockReset();
    });

    function openFirstCommentActions() {
      const commentEl = screen
        .getByText('First comment')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(commentEl);
    }

    it('keeps the edit editor open with the text intact and shows an alert when saving fails', async () => {
      mockOnEditComment.mockRejectedValue(new Error('network'));
      render(<CommentsPanel {...defaultProps} />);
      openFirstCommentActions();

      fireEvent.click(screen.getByText('comment.edit'));
      fireEvent.change(screen.getByDisplayValue('First comment'), {
        target: { value: 'Updated comment' },
      });
      fireEvent.click(screen.getByText('annotation.save'));

      expect(await screen.findByRole('alert')).toHaveTextContent('comment.error.editFailed');
      // Editor stays open with the user's text intact.
      expect(screen.getByDisplayValue('Updated comment')).toBeInTheDocument();
      expect(screen.getByText('annotation.save')).toBeInTheDocument();
    });

    it('keeps the reply editor open with the text intact and shows an alert when replying fails', async () => {
      mockOnReplyToComment.mockRejectedValue(new Error('network'));
      render(<CommentsPanel {...defaultProps} />);
      openFirstCommentActions();

      fireEvent.click(defined(screen.getAllByText('comment.reply')[0]));
      fireEvent.change(screen.getByPlaceholderText('comment.reply'), {
        target: { value: 'My reply text' },
      });
      const cancelBtn = screen.getByText('annotation.cancel');
      const replyForm = cancelBtn.parentElement as HTMLElement;
      fireEvent.click(replyForm.querySelector('button:first-child') as HTMLElement);

      expect(await screen.findByRole('alert')).toHaveTextContent('comment.error.replyFailed');
      expect(screen.getByPlaceholderText('comment.reply')).toHaveValue('My reply text');
    });

    it('shows an alert when resolving a comment fails', async () => {
      mockOnResolveComment.mockRejectedValue(new Error('network'));
      render(<CommentsPanel {...defaultProps} />);
      openFirstCommentActions();

      fireEvent.click(screen.getByText('comment.resolve'));

      expect(await screen.findByRole('alert')).toHaveTextContent('comment.error.resolveFailed');
    });

    it('shows an alert when deleting a comment fails', async () => {
      mockOnDeleteComment.mockRejectedValue(new Error('network'));
      render(<CommentsPanel {...defaultProps} />);
      openFirstCommentActions();

      fireEvent.click(screen.getByText('comment.delete'));

      expect(await screen.findByRole('alert')).toHaveTextContent('comment.error.deleteFailed');
    });

    it('keeps the note editor open and shows an alert when editing a highlight fails', async () => {
      mockOnEditHighlight.mockRejectedValue(new Error('network'));
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);
      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));

      const highlightEl = screen
        .getByText('Highlighted text')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(highlightEl);
      fireEvent.click(screen.getByText('annotation.editNote'));
      fireEvent.change(screen.getByDisplayValue('A note'), {
        target: { value: 'Updated note' },
      });
      fireEvent.click(screen.getByText('annotation.save'));

      expect(await screen.findByRole('alert')).toHaveTextContent('highlight.error.editFailed');
      expect(screen.getByDisplayValue('Updated note')).toBeInTheDocument();
    });

    it('shows an alert when deleting a highlight fails', async () => {
      mockOnDeleteHighlight.mockRejectedValue(new Error('network'));
      const user = userEvent.setup();
      render(<CommentsPanel {...defaultProps} />);
      await user.click(screen.getByRole('tab', { name: /annotation.highlight/ }));

      const highlightEl = screen
        .getByText('Highlighted text')
        .closest('div[class*="rounded-lg"]') as HTMLElement;
      fireEvent.mouseEnter(highlightEl);
      fireEvent.click(screen.getByText('annotation.delete'));

      expect(await screen.findByRole('alert')).toHaveTextContent('highlight.error.deleteFailed');
    });
  });
});
