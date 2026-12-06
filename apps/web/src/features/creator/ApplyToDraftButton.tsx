import type { ReactNode } from 'react';
import { ApplyFeedbackModal } from './ApplyFeedbackModal';
import { useApplyFeedback } from './hooks/useApplyFeedback';

interface ApplyToDraftButtonProps {
  bookId: string | undefined;
  sessionToken: string | null;
  /** Accepted feedback ids to preview/apply when triggered. */
  ids: string[];
  children: ReactNode;
}

/**
 * "Apply to draft" affordance for accepted feedback (issue #1544): the trigger
 * button plus the non-mutating preview modal. One instance per trigger (bulk
 * selection or per-item) keeps the flow self-contained.
 */
export function ApplyToDraftButton({
  bookId,
  sessionToken,
  ids,
  children,
}: ApplyToDraftButtonProps) {
  const apply = useApplyFeedback(bookId, sessionToken);

  return (
    <>
      <button
        type="button"
        className="rounded-lg bg-accent px-3 py-1 text-sm text-white hover:opacity-90"
        onClick={() => void apply.openPreview(ids)}
      >
        {children}
      </button>
      <ApplyFeedbackModal
        isOpen={apply.isOpen}
        items={apply.items}
        applied={apply.applied}
        error={apply.error}
        isApplying={apply.isApplying}
        canApply={apply.canApply}
        onClose={apply.close}
        onApply={() => void apply.confirmApply()}
      />
    </>
  );
}
