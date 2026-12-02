import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { AuthorPublication, PublishManuscriptResponse } from '@do-epub-studio/shared';
import { PublishModal } from './PublishModal';

vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key, locale: 'en', setLocale: vi.fn() }),
}));

const apiRequestMock = vi.fn();
vi.mock('../../../lib/api', () => ({
  apiRequest: (...args: unknown[]) => apiRequestMock(...args),
}));

const publication: AuthorPublication = {
  title: 'My Book',
  creators: ['Author'],
  language: 'en',
  stylesheetAssetIds: [],
  chapters: [{ id: 'ch-1', title: 'Chapter 1', order: 0, contentHtml: '<p>Hi</p>' }],
};

function renderModal(props: Partial<Parameters<typeof PublishModal>[0]> = {}) {
  return render(
    <PublishModal
      isOpen
      onClose={() => {}}
      publication={publication}
      bookId="book-1"
      sessionToken="token-1"
      publishResult={null}
      publishError={null}
      isPublishing={false}
      onPublish={() => {}}
      onBackToBooks={() => {}}
      {...props}
    />,
  );
}

describe('PublishModal accessibility advisory (issue #1543)', () => {
  beforeEach(() => {
    apiRequestMock.mockReset();
  });

  it('fetches the advisory when opened and renders localized known warnings', async () => {
    apiRequestMock.mockResolvedValue({
      warnings: [
        { code: 'author.advisory.missingAlt', message: 'English fallback' },
        { code: 'a11y.claim.conformsTo.pattern', message: 'Raw assessor finding' },
      ],
      certification: 'not-certified',
    });
    renderModal();

    await waitFor(() => {
      expect(apiRequestMock).toHaveBeenCalledWith(
        '/api/author/books/book-1/accessibility-advisory',
        { token: 'token-1' },
      );
    });
    await waitFor(() => {
      expect(screen.getByText('author.advisory.missingAlt')).toBeInTheDocument();
    });
    expect(screen.getByText('Raw assessor finding')).toBeInTheDocument();
    expect(screen.getByText('author.publish.advisoryDisclaimer')).toBeInTheDocument();
  });

  it('encodes the book ID as one advisory URL path segment', async () => {
    apiRequestMock.mockResolvedValue({ warnings: [], certification: 'not-certified' });
    renderModal({ bookId: 'book/one?draft=1' });

    await waitFor(() => {
      expect(apiRequestMock).toHaveBeenCalledWith(
        '/api/author/books/book%2Fone%3Fdraft%3D1/accessibility-advisory',
        { token: 'token-1' },
      );
    });
  });

  it('renders the clear state when the advisory has no warnings', async () => {
    apiRequestMock.mockResolvedValue({ warnings: [], certification: 'not-certified' });
    renderModal();

    await waitFor(() => {
      expect(screen.getByText('author.publish.advisoryClear')).toBeInTheDocument();
    });
  });

  it('renders the unavailable state when the advisory request fails', async () => {
    apiRequestMock.mockRejectedValue(new Error('network down'));
    renderModal();

    await waitFor(() => {
      expect(screen.getByText('author.publish.advisoryUnavailable')).toBeInTheDocument();
    });
  });

  it('shows the advisory returned with the published revision', () => {
    const publishResult: PublishManuscriptResponse = {
      bookId: 'book-1',
      fileId: 'file-1',
      revision: 2,
      sha256: 'a'.repeat(64),
      fileSize: 2048,
      status: 'published',
      accessibilityAdvisory: {
        warnings: [{ code: 'author.advisory.missingSummary', message: 'No summary' }],
        certification: 'not-certified',
      },
    };
    renderModal({ publishResult });

    expect(screen.getByText('author.publish.advisoryTitle')).toBeInTheDocument();
    expect(screen.getByText('author.advisory.missingSummary')).toBeInTheDocument();
  });

  it('does not fetch when closed', () => {
    renderModal({ isOpen: false });
    expect(apiRequestMock).not.toHaveBeenCalled();
  });
});
