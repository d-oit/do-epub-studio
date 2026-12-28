import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NotificationPanel } from '../features/reader/components/notifications/NotificationPanel';
import { useAuthStore } from '../stores/auth';
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

vi.mock('../hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));

const t = vi.fn((key: string) => key);
const onNavigateToComment = vi.fn();
const onClose = vi.fn();

const mockNotifications = [
  {
    id: 'n1',
    bookId: 'b1',
    commentId: 'c1',
    parentCommentId: null,
    type: 'reply',
    message: 'Alice replied to your comment',
    readAt: null,
    createdAt: '2026-07-20T10:00:00Z',
  },
  {
    id: 'n2',
    bookId: 'b1',
    commentId: 'c2',
    parentCommentId: null,
    type: 'reply',
    message: 'Bob replied',
    readAt: '2026-07-21T10:00:00Z',
    createdAt: '2026-07-19T10:00:00Z',
  },
];

describe('NotificationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ sessionToken: 'test-panel-token', bookId: 'b1' });
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/api/notifications?limit=20')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              ok: true,
              data: { notifications: mockNotifications, total: 2, limit: 20, offset: 0 },
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
  });
  afterEach(() => {
    act(() => {
      useAuthStore.setState({ sessionToken: null, bookId: null });
    });
  });

  it('renders dialog with accessible label', async () => {
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      // Labelled by the panel heading ("notifications.title (total)").
      expect(screen.getByRole('dialog', { name: /notifications\.title/ })).toBeInTheDocument();
      expect(screen.getByText('Alice replied to your comment')).toBeInTheDocument();
    });
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <NotificationPanel
        isOpen={false}
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('is anchored as a fixed panel instead of rendering in normal flow (F1)', async () => {
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: /notifications\.title/ })).toBeInTheDocument();
    });
    const dialog = screen.getByRole('dialog', { name: /notifications\.title/ });
    expect(dialog.className).toContain('fixed');
    expect(dialog.className).toContain('top-16');
    expect(dialog.className).toContain('z-50');
  });

  it('calls onClose on Escape and returns focus to the toolbar bell (F1)', async () => {
    render(
      <div>
        <button type="button" id="reader-notifications-trigger">
          bell
        </button>
        <NotificationPanel
          isOpen
          t={t}
          onNavigateToComment={onNavigateToComment}
          onClose={onClose}
        />
      </div>,
    );
    await waitFor(() => {
      expect(screen.getByText('Alice replied to your comment')).toBeInTheDocument();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(document.getElementById('reader-notifications-trigger')).toHaveFocus();
    });
  });

  it('shows loading state initially', () => {
    // Uses Promise constructor because apps/web compiles against the ES2022 lib (LEARNINGS.md).
    mockFetch.mockImplementation(() => new Promise<Response>(() => {}));
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    expect(screen.getByText('common.loading')).toBeInTheDocument();
  });

  it('shows empty state when no notifications', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/api/notifications?limit=20')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              ok: true,
              data: { notifications: [], total: 0, limit: 20, offset: 0 },
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('notifications.empty')).toBeInTheDocument();
    });
  });

  it('renders notification messages', async () => {
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('Alice replied to your comment')).toBeInTheDocument();
      expect(screen.getByText('Bob replied')).toBeInTheDocument();
    });
  });

  it('shows mark all read button when unread notifications exist', async () => {
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('notifications.markAllRead')).toBeInTheDocument();
    });
  });

  it('calls onClose when close button clicked', async () => {
    const user = userEvent.setup();
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('Alice replied to your comment')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'common.close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('navigates to comment when notification clicked', async () => {
    const user = userEvent.setup();
    render(
      <NotificationPanel
        isOpen
        t={t}
        onNavigateToComment={onNavigateToComment}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('Alice replied to your comment')).toBeInTheDocument();
    });
    await user.click(screen.getByText('Alice replied to your comment'));
    expect(onNavigateToComment).toHaveBeenCalledWith('b1', 'c1');
  });
});
