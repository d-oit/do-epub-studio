import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MyLibraryPage } from '../features/library/MyLibraryPage';

vi.mock('../lib/api', () => ({
  apiRequest: vi.fn(),
}));

vi.mock('../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../components/ui', () => ({
  AppLogo: () => <div data-testid="app-logo" />,
  ProgressBar: ({ value, label }: { value?: number; label?: string }) => (
    <div data-testid="progress-bar" data-value={value}>
      {label}
    </div>
  ),
}));

vi.mock('@do-epub-studio/ui', () => ({
  Spinner: () => <div data-testid="spinner" />,
  Skeleton: ({ className }: { className?: string }) => (
    <div data-testid="skeleton" className={className} />
  ),
}));

vi.mock('../config/app-identity', () => ({
  APP_NAME: 'Test App',
  APP_VERSION_LABEL: 'v0.0.1',
}));

import { apiRequest } from '../lib/api';
const mockApiRequest = vi.mocked(apiRequest);

const mockPaginatedResponse = {
  items: [
    {
      id: '1',
      slug: 'book-1',
      title: 'In Progress Book',
      authorName: 'Author A',
      progressPercent: 45,
      progressUpdatedAt: '2026-07-20T00:00:00Z',
    },
    {
      id: '2',
      slug: 'book-2',
      title: 'Not Started Book',
      authorName: 'Author B',
      progressPercent: 0,
      progressUpdatedAt: null,
    },
    {
      id: '3',
      slug: 'book-3',
      title: 'Completed Book',
      authorName: 'Author C',
      progressPercent: 100,
      progressUpdatedAt: '2026-07-15T00:00:00Z',
    },
  ],
  total: 3,
  page: 1,
  pageSize: 50,
  hasMore: false,
};

function renderLibrary() {
  return render(
    <MemoryRouter>
      <MyLibraryPage />
    </MemoryRouter>,
  );
}

describe('MyLibraryPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading skeleton initially', () => {
    mockApiRequest.mockImplementation(() => new Promise(() => {}));
    renderLibrary();
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
  });

  it('shows error message on fetch failure', async () => {
    mockApiRequest.mockRejectedValue(new Error('Failed to load'));
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Failed to load');
    });
  });

  it('shows empty state when no books', async () => {
    mockApiRequest.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      hasMore: false,
    });
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText('library.empty')).toBeInTheDocument();
    });
  });

  it('renders books grouped by progress status', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText('library.inProgress')).toBeInTheDocument();
      expect(screen.getByText('library.notStarted')).toBeInTheDocument();
      expect(screen.getByText('library.completed')).toBeInTheDocument();
    });
  });

  it('renders book titles as links', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      const link1 = screen.getByText('In Progress Book').closest('a');
      expect(link1).toHaveAttribute('href', '/read/book-1');
      const link2 = screen.getByText('Not Started Book').closest('a');
      expect(link2).toHaveAttribute('href', '/read/book-2');
      const link3 = screen.getByText('Completed Book').closest('a');
      expect(link3).toHaveAttribute('href', '/read/book-3');
    });
  });

  it('renders page title', async () => {
    mockApiRequest.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      hasMore: false,
    });
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText('library.title')).toBeInTheDocument();
    });
  });

  it('shows ProgressBar for in-progress books', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      const bars = screen.getAllByTestId('progress-bar');
      expect(bars).toHaveLength(1);
      expect(bars[0]).toHaveAttribute('data-value', '45');
    });
  });

  it('does not show ProgressBar for not-started or completed books', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      const inProgressBars = screen
        .getByText('library.inProgress')
        .closest('section')
        ?.querySelectorAll('[data-testid="progress-bar"]');
      expect(inProgressBars).toHaveLength(1);
      const notStartedBars = screen
        .getByText('library.notStarted')
        .closest('section')
        ?.querySelectorAll('[data-testid="progress-bar"]');
      expect(notStartedBars).toHaveLength(0);
      const completedBars = screen
        .getByText('library.completed')
        .closest('section')
        ?.querySelectorAll('[data-testid="progress-bar"]');
      expect(completedBars).toHaveLength(0);
    });
  });

  it('calls apiRequest with pagination params and the resume sort (issue #1658)', async () => {
    mockApiRequest.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      hasMore: false,
    });
    renderLibrary();
    await waitFor(() => {
      expect(mockApiRequest).toHaveBeenCalledWith('/api/books?limit=50&offset=0&sort=resume', {
        token: undefined,
      });
    });
  });

  it('renders author names when present', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText('Author A')).toBeInTheDocument();
      expect(screen.getByText('Author B')).toBeInTheDocument();
      expect(screen.getByText('Author C')).toBeInTheDocument();
    });
  });

  it('renders "library.finished" badge for completed books', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      const completedSection = screen.getByText('library.completed').closest('section');
      expect(completedSection).toHaveTextContent('library.finished');
    });
  });

  it('shows Load More button when hasMore is true', async () => {
    mockApiRequest.mockResolvedValue({ ...mockPaginatedResponse, hasMore: true });
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText('library.loadMore')).toBeInTheDocument();
    });
  });

  it('does not show Load More button when hasMore is false', async () => {
    mockApiRequest.mockResolvedValue(mockPaginatedResponse);
    renderLibrary();
    await waitFor(() => {
      expect(screen.queryByText('library.loadMore')).not.toBeInTheDocument();
    });
  });
});
