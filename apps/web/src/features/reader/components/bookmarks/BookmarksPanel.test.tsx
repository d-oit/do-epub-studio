import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BookmarksPanel } from './BookmarksPanel';
import type { Bookmark } from '../../../../stores';
import { defined } from '../../../../__tests__/helpers';

vi.mock('../../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const mockBookmarks: Bookmark[] = [
  {
    id: 'bm-1',
    label: 'Chapter 1 Start',
    locator: { cfi: 'epubcfi(/6/2)' },
    createdAt: '2026-01-01T00:00:00Z',
  },
  { id: 'bm-2', label: null, locator: { cfi: 'epubcfi(/6/4)' }, createdAt: '2026-01-02T00:00:00Z' },
];

describe('BookmarksPanel', () => {
  const defaultProps = {
    isOpen: true,
    bookmarks: mockBookmarks,
    onClose: vi.fn(),
    onAddBookmark: vi.fn(),
    onDeleteBookmark: vi.fn(),
    onNavigate: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns null when isOpen is false', () => {
    const { container } = render(<BookmarksPanel {...defaultProps} isOpen={false} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders when open', () => {
    render(<BookmarksPanel {...defaultProps} />);
    expect(screen.getByText('reader.bookmarks.title')).toBeInTheDocument();
  });

  it('renders bookmark labels', () => {
    render(<BookmarksPanel {...defaultProps} />);
    expect(screen.getByText('Chapter 1 Start')).toBeInTheDocument();
    expect(screen.getByText('reader.bookmarks.untitled')).toBeInTheDocument();
  });

  it('calls onNavigate when bookmark clicked', () => {
    render(<BookmarksPanel {...defaultProps} />);
    fireEvent.click(screen.getByText('Chapter 1 Start'));
    expect(defaultProps.onNavigate).toHaveBeenCalledWith(mockBookmarks[0]);
  });

  it('calls onAddBookmark when add button clicked', () => {
    render(<BookmarksPanel {...defaultProps} />);
    fireEvent.click(screen.getByLabelText('a11y.add_bookmark'));
    expect(defaultProps.onAddBookmark).toHaveBeenCalled();
  });

  it('asks for confirmation before deleting instead of deleting instantly (F3)', () => {
    render(<BookmarksPanel {...defaultProps} />);
    const deleteButtons = screen.getAllByLabelText('a11y.delete_bookmark');
    fireEvent.click(defined(deleteButtons[0]));
    expect(defaultProps.onDeleteBookmark).not.toHaveBeenCalled();
    expect(screen.getByText('reader.bookmarks.confirmDeleteTitle')).toBeInTheDocument();
  });

  it('calls onDeleteBookmark when the deletion is confirmed', () => {
    render(<BookmarksPanel {...defaultProps} />);
    fireEvent.click(defined(screen.getAllByLabelText('a11y.delete_bookmark')[0]));
    fireEvent.click(screen.getByRole('button', { name: 'reader.bookmarks.confirmDelete' }));
    expect(defaultProps.onDeleteBookmark).toHaveBeenCalledWith('bm-1');
  });

  it('does not delete when the confirmation is cancelled', async () => {
    render(<BookmarksPanel {...defaultProps} />);
    fireEvent.click(defined(screen.getAllByLabelText('a11y.delete_bookmark')[0]));
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() =>
      expect(screen.queryByText('reader.bookmarks.confirmDeleteTitle')).not.toBeInTheDocument(),
    );
    expect(defaultProps.onDeleteBookmark).not.toHaveBeenCalled();
  });

  it('Escape dismisses the confirmation dialog without closing the panel (F3)', async () => {
    render(<BookmarksPanel {...defaultProps} />);
    fireEvent.click(defined(screen.getAllByLabelText('a11y.delete_bookmark')[0]));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    expect(defaultProps.onDeleteBookmark).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByText('reader.bookmarks.confirmDeleteTitle')).not.toBeInTheDocument(),
    );
  });

  it('shows a localized error when the deletion fails (F3)', async () => {
    const onDeleteBookmark = vi.fn().mockRejectedValue(new Error('network'));
    render(<BookmarksPanel {...defaultProps} onDeleteBookmark={onDeleteBookmark} />);
    fireEvent.click(defined(screen.getAllByLabelText('a11y.delete_bookmark')[0]));
    fireEvent.click(screen.getByRole('button', { name: 'reader.bookmarks.confirmDelete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('reader.bookmarks.deleteFailed');
  });

  it('calls onClose when close button clicked', () => {
    render(<BookmarksPanel {...defaultProps} />);
    const buttons = screen.getAllByRole('button');
    const closeButton = buttons.find((b) => b.querySelector('svg path[d*="18L18 6"]'));
    if (closeButton) fireEvent.click(closeButton);
    expect(defaultProps.onClose).toHaveBeenCalled();
  });

  it('shows empty message when no bookmarks', () => {
    render(<BookmarksPanel {...defaultProps} bookmarks={[]} />);
    expect(screen.getByText('reader.bookmarks.empty')).toBeInTheDocument();
  });

  it('calls onClose on Escape key', () => {
    render(<BookmarksPanel {...defaultProps} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(defaultProps.onClose).toHaveBeenCalled();
  });

  it('renders dates', () => {
    render(<BookmarksPanel {...defaultProps} />);
    // dateStyle:'medium' produces "Jan 1, 2026" for 2026-01-01 in en locale
    expect(screen.getByText('Jan 1, 2026')).toBeInTheDocument();
  });

  it('marks the panel as a named inline-size container (ADR-105)', () => {
    const { container } = render(<BookmarksPanel {...defaultProps} />);
    const panel = container.querySelector('[data-container-name="bookmarks-panel"]');
    expect(panel).toBeInTheDocument();
    expect(panel).toHaveClass('cq');
    expect(panel).toHaveClass('cq--bookmarks-panel');
  });

  it('applies cq-bookmark-row class so container queries can stack items horizontally', () => {
    const { container } = render(<BookmarksPanel {...defaultProps} />);
    const rows = container.querySelectorAll('.cq-bookmark-row');
    expect(rows).toHaveLength(mockBookmarks.length);
  });
});
