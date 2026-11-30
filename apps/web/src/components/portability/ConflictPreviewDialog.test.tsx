import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ConflictPreviewDialog } from './ConflictPreviewDialog';
import type { PortabilityPreview } from '../../lib/portability/import';

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => {
      if (!params) return key;
      const entries = Object.entries(params)
        .map(([k, v]) => `${k}=${v}`)
        .join(',');
      return `${key}(${entries})`;
    },
  }),
}));

function makePreview(overrides?: Partial<PortabilityPreview>): PortabilityPreview {
  return {
    envelope: {
      format: 'do-epub-studio.portability',
      version: 1,
      profile: 'https://do-epub-studio.org/profiles/portability/v1',
      id: 'env-1',
      exportedAt: '2026-11-30T00:00:00.000Z',
      scope: 'account',
      items: [],
    },
    scope: 'account',
    publications: [
      {
        bookId: 'book-1',
        title: 'The Odyssey',
        progressStatus: 'update',
        currentProgressRevision: 1,
        annotations: [
          {
            kind: 'highlight',
            sourceId: 'h1',
            targetId: 't1',
            anchorQuality: 'exact',
            status: 'new',
          },
          {
            kind: 'bookmark',
            sourceId: 'b1',
            targetId: 't2',
            anchorQuality: 'weak',
            status: 'duplicate',
          },
          {
            kind: 'comment',
            sourceId: 'c1',
            targetId: 't3',
            anchorQuality: 'unanchored',
            status: 'conflict',
          },
        ],
        reanchorReport: { exact: 2, weak: 1, unanchored: 1 },
      },
      {
        bookId: 'book-2',
        title: 'The Iliad',
        progressStatus: 'new',
        currentProgressRevision: 0,
        annotations: [
          {
            kind: 'highlight',
            sourceId: 'h2',
            targetId: 't4',
            anchorQuality: 'exact',
            status: 'new',
          },
        ],
        reanchorReport: { exact: 3, weak: 0, unanchored: 2 },
      },
    ],
    missingBooks: [{ bookId: 'book-3', title: 'Lost Manuscript' }],
    preferences: null,
    summary: {
      totalAnnotations: 4,
      newAnnotations: 2,
      duplicateAnnotations: 1,
      conflictAnnotations: 1,
      books: 2,
      skippedBooks: 1,
    },
    ...overrides,
  };
}

describe('ConflictPreviewDialog', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <ConflictPreviewDialog
        isOpen={false}
        preview={makePreview()}
        isApplying={false}
        error={null}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(container.innerHTML).toBe('');
  });

  it('renders summary stats, aggregated reanchor counts, per-book breakdowns, and missing books', () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();

    render(
      <ConflictPreviewDialog
        isOpen={true}
        preview={makePreview()}
        isApplying={false}
        error={null}
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText('portability.previewTitle')).toBeInTheDocument();
    expect(screen.getByText('portability.books')).toBeInTheDocument();
    expect(screen.getByText('portability.exact(count=5)')).toBeInTheDocument();
    expect(screen.getByText('portability.weak(count=1)')).toBeInTheDocument();
    expect(screen.getByText('portability.unanchored(count=3)')).toBeInTheDocument();

    expect(screen.getByText('The Odyssey')).toBeInTheDocument();
    expect(
      screen.getByText('portability.bookSummary(new=1,duplicate=1,conflict=1)'),
    ).toBeInTheDocument();
    expect(screen.getByText('The Iliad')).toBeInTheDocument();
    expect(
      screen.getByText('portability.bookSummary(new=1,duplicate=0,conflict=0)'),
    ).toBeInTheDocument();

    expect(screen.getByText('portability.skippedBooks')).toBeInTheDocument();
    expect(screen.getByText('Lost Manuscript')).toBeInTheDocument();
    expect(screen.getByText('portability.skippedBookBadge')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'portability.cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'portability.confirmImport' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('handles null preview, error alert, and applying state cleanly', () => {
    render(
      <ConflictPreviewDialog
        isOpen={true}
        preview={null}
        isApplying={true}
        error="Import failed due to network error"
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Import failed due to network error');
    expect(screen.queryByText('portability.reanchorTitle')).not.toBeInTheDocument();
    expect(screen.queryByText('portability.skippedBooks')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'portability.cancel' })).toBeDisabled();
    expect(screen.getByText('portability.applying')).toBeInTheDocument();
  });
});
