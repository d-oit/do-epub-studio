import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { FeedbackWorkspacePage } from './FeedbackWorkspacePage';
import { useCreatorStore } from '../../stores/creator-feedback';
import type { FeedbackItem } from '../../lib/api/feedback';

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (k: string) => k, locale: 'en' }),
}));

const authState = vi.hoisted(() => ({
  sessionToken: 'token',
  isAdmin: false,
  capabilities: { canAuthor: true },
}));

vi.mock('../../stores/auth', () => ({
  useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState),
}));

vi.mock('../../lib/api/creator', async () => {
  const actual = await import('../../lib/api/creator');
  return {
    ...actual,
    fetchCreatorFeedback: vi.fn(),
    fetchCreatorFeedbackDetail: vi.fn(),
    replyAsCreator: vi.fn(),
    setDisposition: vi.fn(),
    exportFeedback: vi.fn(),
    fetchReferences: vi.fn().mockResolvedValue([]),
    fetchStyleProfile: vi.fn().mockResolvedValue(null),
    fetchAssistanceConsent: vi.fn().mockResolvedValue({ allowed: false, cloudQualified: false }),
    setAssistanceConsent: vi.fn(),
  };
});

vi.mock('../../lib/api/core', () => ({
  apiRequest: vi.fn().mockResolvedValue({ draftVersion: 5 }),
}));

vi.mock('../../lib/api/author', async () => {
  const actual = await import('../../lib/api/author');
  return {
    ...actual,
    previewApplyFeedback: vi.fn(),
    applyFeedback: vi.fn(),
  };
});

import { fetchCreatorFeedback, fetchCreatorFeedbackDetail } from '../../lib/api/creator';
import { applyFeedback, previewApplyFeedback } from '../../lib/api/author';
import { apiRequest } from '../../lib/api/core';
vi.mock('./hooks/useCreatorBooks', () => ({
  useCreatorBooks: () => ({
    books: [{ id: 'b1', slug: 'demo', title: 'Demo Book' }],
    isLoading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

function item(overrides: Partial<FeedbackItem> = {}): FeedbackItem {
  return {
    id: 'f1',
    kind: 'suggestion',
    category: 'grammar',
    body: 'The passage drops the subject.',
    proposedText: null,
    anchor: { chapterRef: 'ch1.xhtml', cfi: 'epubcfi(/6/2)', selectedText: 'The lamplighter w' },
    status: 'open',
    replyCount: 0,
    replies: [],
    createdAt: 'now',
    updatedAt: 'now',
    ...overrides,
  };
}

async function renderWorkspace(): Promise<void> {
  render(
    <MemoryRouter initialEntries={['/creator/books/b1/feedback']}>
      <Routes>
        <Route path="/creator/books/:bookId/feedback" element={<FeedbackWorkspacePage />} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(useCreatorStore.getState().items.length).toBe(1));
}

describe('FeedbackWorkspacePage heading', () => {
  it('names the book instead of its id when the route is opened directly', async () => {
    // Direct navigation leaves the creator store's book list empty; the
    // session-cached assigned books supply the title.
    useCreatorStore.setState({
      books: [],
      items: [],
      selectedId: null,
      isLoading: false,
      error: null,
    });
    vi.mocked(fetchCreatorFeedback).mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/creator/books/b1/feedback']}>
        <Routes>
          <Route path="/creator/books/:bookId/feedback" element={<FeedbackWorkspacePage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Demo Book' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'b1' })).not.toBeInTheDocument();
  });
});

describe('FeedbackWorkspacePage provenance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCreatorStore.setState({
      books: [{ id: 'b1', slug: 'demo', title: 'Demo Book' }],
      items: [],
      selectedId: null,
      isLoading: false,
      error: null,
    });
  });

  it('labels the anchor state and the reference drift for the reviewer', async () => {
    vi.mocked(fetchCreatorFeedback).mockResolvedValue([
      item({ anchorState: 'source_changed', referencesDrifted: true }),
    ]);
    vi.mocked(fetchCreatorFeedbackDetail).mockResolvedValue(
      item({ anchorState: 'source_changed', referencesDrifted: true }),
    );

    await renderWorkspace();
    fireEvent.click(screen.getByText('The passage drops the subject.'));

    await waitFor(() => {
      expect(screen.getByText('ref.anchorSourceChanged')).toBeInTheDocument();
    });
    expect(screen.getByText('ref.revisionDrifted')).toBeInTheDocument();
    expect(screen.queryByText('ref.anchorResolved')).not.toBeInTheDocument();
  });

  it('shows a resolved anchor without a drift marker when nothing moved', async () => {
    vi.mocked(fetchCreatorFeedback).mockResolvedValue([
      item({ anchorState: 'resolved', referencesDrifted: false }),
    ]);
    vi.mocked(fetchCreatorFeedbackDetail).mockResolvedValue(
      item({ anchorState: 'resolved', referencesDrifted: false }),
    );

    await renderWorkspace();
    fireEvent.click(screen.getByText('The passage drops the subject.'));

    await waitFor(() => {
      expect(screen.getByText('ref.anchorResolved')).toBeInTheDocument();
    });
    expect(screen.queryByText('ref.revisionDrifted')).not.toBeInTheDocument();
    expect(screen.queryByText('ref.anchorSourceChanged')).not.toBeInTheDocument();
  });
});

describe('FeedbackWorkspacePage apply to draft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCreatorStore.setState({
      books: [{ id: 'b1', slug: 'demo', title: 'Demo Book' }],
      items: [],
      selectedId: null,
      isLoading: false,
      error: null,
    });
    authState.capabilities.canAuthor = true;
    vi.mocked(apiRequest).mockResolvedValue({ draftVersion: 5 });
    vi.mocked(previewApplyFeedback).mockResolvedValue({
      draftVersion: 5,
      items: [
        {
          feedbackId: 'f1',
          kind: 'suggestion',
          status: 'exact',
          chapterId: 'c1',
          chapterTitle: 'Chapter 1',
          beforeText: 'The lamplighter w',
          afterText: 'The lamplighter walked',
          note: null,
        },
      ],
    });
    vi.mocked(applyFeedback).mockResolvedValue({
      draftVersion: 6,
      publication: {
        title: 'Demo Book',
        creators: ['Ada'],
        language: 'en',
        stylesheetAssetIds: [],
        chapters: [{ id: 'c1', title: 'Chapter 1', order: 0, contentHtml: '<p>x</p>' }],
      },
      applied: [{ feedbackId: 'f1', status: 'exact', chapterId: 'c1' }],
      skipped: [],
    });
  });
  it('hides the apply action when the session lacks author capability', async () => {
    authState.capabilities.canAuthor = false;
    vi.mocked(fetchCreatorFeedback).mockResolvedValue([
      item({ status: 'accepted', anchorState: 'resolved' }),
    ]);
    vi.mocked(fetchCreatorFeedbackDetail).mockResolvedValue(
      item({ status: 'accepted', anchorState: 'resolved' }),
    );

    await renderWorkspace();
    fireEvent.click(screen.getByText('The passage drops the subject.'));
    await waitFor(() => expect(screen.getByText('ref.anchorResolved')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'creator.applyToDraft' })).not.toBeInTheDocument();
  });

  it('opens the preview from an accepted item and marks it resolved after applying', async () => {
    vi.mocked(fetchCreatorFeedback).mockResolvedValue([item({ status: 'accepted' })]);
    vi.mocked(fetchCreatorFeedbackDetail).mockResolvedValue(item({ status: 'accepted' }));

    await renderWorkspace();
    fireEvent.click(screen.getByText('The passage drops the subject.'));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'creator.applyToDraft' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'creator.applyToDraft' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'creator.applyPreviewTitle' })).toBeVisible();
    });
    expect(screen.getByText('The lamplighter walked')).toBeInTheDocument();
    expect(screen.getByText('creator.applyStatusExact')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'creator.applyConfirm' }));

    await waitFor(() => {
      expect(screen.getByText('creator.applySuccessTitle')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'creator.applyDone' }));
    await waitFor(() => {
      expect(useCreatorStore.getState().items.find((f) => f.id === 'f1')?.status).toBe('resolved');
    });
    expect(applyFeedback).toHaveBeenCalledWith('b1', ['f1'], 5, 'token');
  });
});
