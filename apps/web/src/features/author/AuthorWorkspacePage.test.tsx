import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthorWorkspacePage } from './AuthorWorkspacePage';
import { apiRequest as pageApiRequest } from '../../lib/api';
import { apiRequest } from '../../lib/api/core';
import type { AuthorPublication } from '@do-epub-studio/shared';

vi.mock('../../lib/api', () => ({
  apiRequest: vi.fn(),
}));

vi.mock('../../lib/api/core', () => ({
  apiRequest: vi.fn(),
}));

vi.mock('../../lib/api/author-assets', () => ({
  listAuthorAssets: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key, locale: 'en' }),
}));

vi.mock('../../stores/auth', () => ({
  useAuthStore: Object.assign(
    vi.fn(
      (
        selector: (s: {
          sessionToken: string;
          isAdmin: boolean;
          bookSlug: string | null;
        }) => unknown,
      ) => selector({ sessionToken: 'tok', isAdmin: true, bookSlug: null }),
    ),
    { getState: () => ({ sessionToken: 'tok' }), subscribe: vi.fn() },
  ),
}));

const PUBLICATION: AuthorPublication = {
  title: 'Book Title',
  creators: ['Ada Lovelace'],
  language: 'en',
  identifier: 'urn:uuid:test',
  stylesheetAssetIds: [],
  chapters: [{ id: 'c1', title: 'Chapter 1', order: 0, contentHtml: '<p>hi</p>' }],
};

const MANUSCRIPT = {
  bookId: 'b1',
  bookSlug: 'book-slug',
  publication: PUBLICATION,
  draftVersion: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const IMPORT_RESULT = {
  bookId: 'b1',
  draftVersion: 4,
  publication: PUBLICATION,
  assetsCreated: 2,
  assetsSkipped: 0,
  chaptersImported: 1,
  warnings: [],
};

async function renderWorkspace() {
  render(
    <MemoryRouter initialEntries={['/admin/books/b1/author']}>
      <Routes>
        <Route path="/admin/books/:bookId/author" element={<AuthorWorkspacePage />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Book Title' });
}

describe('AuthorWorkspacePage import from published EPUB', () => {
  beforeEach(() => {
    vi.mocked(pageApiRequest).mockResolvedValue(MANUSCRIPT);
    vi.mocked(apiRequest).mockImplementation((endpoint) => {
      if (endpoint.includes('/import-epub')) return Promise.resolve(IMPORT_RESULT);
      return Promise.resolve({ assets: [] });
    });
  });

  it('confirms replacement, posts the expected version, and shows the result', async () => {
    const user = userEvent.setup();
    await renderWorkspace();

    await user.click(screen.getByRole('button', { name: 'author.import.button' }));
    const dialog = screen.getByRole('dialog', { name: 'author.import.modalTitle' });
    expect(dialog).toBeVisible();
    expect(dialog).toHaveTextContent('author.import.replaceWarning');

    await user.click(screen.getByRole('button', { name: 'author.import.confirm' }));

    await screen.findByRole('heading', { name: 'author.import.successTitle' });
    expect(vi.mocked(apiRequest)).toHaveBeenLastCalledWith(
      '/api/author/books/b1/import-epub',
      expect.objectContaining({
        method: 'POST',
        token: 'tok',
        body: JSON.stringify({ expectedVersion: 3 }),
      }),
    );
    expect(screen.getByText(/author.import.summary/)).toBeInTheDocument();
  });

  it('surfaces a draft-version conflict and offers a reload affordance', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((endpoint) => {
      if (endpoint.includes('/import-epub')) {
        return Promise.reject(new Error('CONCURRENCY_CONFLICT: changed in another session'));
      }
      return Promise.resolve({ assets: [] });
    });
    await renderWorkspace();

    await user.click(screen.getByRole('button', { name: 'author.import.button' }));
    await user.click(screen.getByRole('button', { name: 'author.import.confirm' }));

    await waitFor(() => {
      expect(
        screen
          .getAllByRole('alert')
          .some((alert) => alert.textContent?.includes('author.conflict.message')),
      ).toBe(true);
    });
    expect(screen.getByRole('button', { name: 'author.reloadDraft' })).toBeVisible();
  });
});
