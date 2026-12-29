import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BookCard } from './BookCard';
import type { LibraryBookResponse } from '@do-epub-studio/shared';
import type { OfflineBookStatus } from './hooks/useOfflineBook';

const offlineMock = vi.hoisted(() => ({
  useOfflineBook: vi.fn(),
}));

vi.mock('./hooks/useOfflineBook', () => ({
  useOfflineBook: offlineMock.useOfflineBook,
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const book: LibraryBookResponse = {
  id: 'book-1',
  slug: 'book-1',
  title: 'Test Book',
  authorName: null,
  visibility: 'private',
  coverImageUrl: null,
  description: null,
  language: 'en',
  progressPercent: 0,
  progressUpdatedAt: null,
};

function mockOfflineStatus(status: OfflineBookStatus) {
  offlineMock.useOfflineBook.mockReturnValue({
    status,
    busy: false,
    download: vi.fn(),
    remove: vi.fn(),
    refresh: vi.fn(),
  });
}

function renderCard() {
  return render(
    <MemoryRouter>
      <BookCard book={book} />
    </MemoryRouter>,
  );
}

describe('BookCard offline controls (GOAP-318 library a11y P2s)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('announces the ready state via role="status" and gives Remove a 44px touch target', () => {
    mockOfflineStatus({ kind: 'ready' });
    renderCard();
    expect(screen.getByRole('status')).toHaveTextContent('library.offline.ready');
    expect(screen.getByRole('button', { name: 'library.offline.remove' })).toHaveClass(
      'touch-target',
    );
  });

  it('announces the downloading label without live-announcing every percent tick', () => {
    mockOfflineStatus({ kind: 'downloading', percent: 40 });
    renderCard();
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('library.offline.downloading');
    expect(status.textContent).not.toContain('40');
    expect(screen.getByText(/40%/)).toBeInTheDocument();
  });

  it('gives the retry-remove control a 44px touch target on failure', () => {
    mockOfflineStatus({ kind: 'remove-failed', message: 'network' });
    renderCard();
    expect(screen.getByRole('alert')).toHaveTextContent('library.offline.removeFailed');
    expect(screen.getByRole('button', { name: 'library.offline.retryRemove' })).toHaveClass(
      'touch-target',
    );
  });

  it('gives the download control a 44px touch target', () => {
    mockOfflineStatus({ kind: 'not-downloaded' });
    renderCard();
    expect(screen.getByRole('button', { name: 'library.offline.download' })).toHaveClass(
      'touch-target',
    );
  });

  it('gives the retry control a 44px touch target after a failed download', () => {
    mockOfflineStatus({ kind: 'failed', message: 'network' });
    renderCard();
    expect(screen.getByRole('button', { name: 'library.offline.retry' })).toHaveClass(
      'touch-target',
    );
  });
});
