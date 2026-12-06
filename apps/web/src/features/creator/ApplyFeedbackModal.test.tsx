import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApplyFeedbackModal } from './ApplyFeedbackModal';
import type { ApplyFeedbackData, ApplyFeedbackPreviewItem } from '../../lib/api/author';

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key, locale: 'en' }),
}));

const ITEMS: ApplyFeedbackPreviewItem[] = [
  {
    feedbackId: 'f1',
    kind: 'suggestion',
    status: 'exact',
    chapterId: 'c1',
    chapterTitle: 'Chapter 1',
    beforeText: 'The old sentence.',
    afterText: 'The new sentence.',
    note: null,
  },
  {
    feedbackId: 'f2',
    kind: 'comment',
    status: 'unresolvable',
    chapterId: null,
    chapterTitle: null,
    beforeText: 'A passage that moved.',
    afterText: null,
    note: 'No matching passage left in the draft.',
  },
];

describe('ApplyFeedbackModal', () => {
  it('renders side-by-side passages with status badges and notes', () => {
    render(
      <ApplyFeedbackModal
        isOpen
        items={ITEMS}
        applied={null}
        error={null}
        isApplying={false}
        canApply
        onClose={vi.fn()}
        onApply={vi.fn()}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'creator.applyPreviewTitle' })).toBeVisible();
    expect(screen.getByText('creator.applyStatusExact')).toBeInTheDocument();
    expect(screen.getByText('creator.applyStatusUnresolvable')).toBeInTheDocument();
    expect(screen.getAllByText('The old sentence.')).toHaveLength(1);
    expect(screen.getByText('The new sentence.')).toBeInTheDocument();
    expect(screen.getByText('The old sentence.')).toBeInTheDocument();
    expect(screen.getByText('A passage that moved.')).toBeInTheDocument();
    expect(screen.getByText(/No matching passage left in the draft\./)).toBeInTheDocument();
    expect(screen.getByText(/creator.applyNote/)).toBeInTheDocument();
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
  });
  it('disables confirmation when nothing can be applied', () => {
    render(
      <ApplyFeedbackModal
        isOpen
        items={ITEMS.filter((item) => item.kind === 'comment')}
        applied={null}
        error={null}
        isApplying={false}
        canApply={false}
        onClose={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'creator.applyConfirm' })).toBeDisabled();
  });

  it('calls onApply when confirming and shows the result summary afterwards', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const applied: ApplyFeedbackData = {
      draftVersion: 4,
      publication: {
        title: 'X',
        creators: ['A'],
        language: 'en',
        stylesheetAssetIds: [],
        chapters: [],
      },
      applied: [{ feedbackId: 'f1', status: 'exact', chapterId: 'c1' }],
      skipped: [{ feedbackId: 'f2', reason: 'unresolvable' }],
    };

    const { rerender } = render(
      <ApplyFeedbackModal
        isOpen
        items={ITEMS}
        applied={null}
        error={null}
        isApplying={false}
        canApply
        onClose={vi.fn()}
        onApply={onApply}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'creator.applyConfirm' }));
    expect(onApply).toHaveBeenCalledTimes(1);

    rerender(
      <ApplyFeedbackModal
        isOpen
        items={ITEMS}
        applied={applied}
        error={null}
        isApplying={false}
        canApply
        onClose={vi.fn()}
        onApply={onApply}
      />,
    );

    expect(screen.getByRole('heading', { name: 'creator.applySuccessTitle' })).toBeInTheDocument();
    expect(screen.getByText(/creator.applySummary/)).toBeInTheDocument();
    expect(screen.getByText(/unresolvable/)).toBeInTheDocument();
  });
});
