import { AppError } from './http-errors';

/**
 * The canonical editorial-feedback state machine shared by the creator
 * disposition route and the author apply-feedback route. Every status change
 * MUST pass through {@link assertLegalFeedbackTransition} so the two surfaces
 * can never drift apart.
 *
 * - Suggestion lifecycle: open → accepted/declined → (accepted) resolved
 *   on author application; any non-terminal state can be reopened.
 * - Comment lifecycle: open → resolved on author application; reopened from
 *   resolved.
 * - withdrawn is terminal and never listed as a target.
 */
export const LEGAL_TRANSITIONS: Record<string, readonly string[]> = {
  'open|suggestion': ['accepted', 'declined'],
  'open|comment': ['resolved'],
  'accepted|suggestion': ['open', 'resolved'],
  'declined|suggestion': ['open'],
  'resolved|comment': ['open'],
};

/**
 * Throw unless `next` is a legal disposition for an item with `kind` in
 * `status`. Mirrors the creator disposition route's rejection shape so the
 * apply-feedback path reports the same wire code.
 */
export function assertLegalFeedbackTransition(
  kind: 'suggestion' | 'comment',
  status: string,
  next: string,
): void {
  const allowed = LEGAL_TRANSITIONS[`${status}|${kind}`] ?? [];
  if (!allowed.includes(next)) {
    throw new AppError(
      `Illegal disposition ${next} for ${kind} in status ${status}`,
      'ILLEGAL_DISPOSITION',
      422,
    );
  }
}
