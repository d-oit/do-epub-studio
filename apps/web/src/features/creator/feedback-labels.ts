import type { TFunction } from '../../hooks/useTranslation';
import type { FeedbackAnchorState, FeedbackStatus } from '../../lib/api/feedback';

export const STATUSES: FeedbackStatus[] = ['open', 'accepted', 'declined', 'resolved'];

/** Read-time anchor states, labelled for the reviewer looking at provenance. */
export const ANCHOR_STATE_LABEL: Record<
  FeedbackAnchorState,
  'ref.anchorResolved' | 'ref.anchorSourceChanged' | 'ref.anchorUnresolved'
> = {
  resolved: 'ref.anchorResolved',
  source_changed: 'ref.anchorSourceChanged',
  unresolved: 'ref.anchorUnresolved',
};

export function statusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'accepted':
      return t('feedback.statusAccepted');
    case 'declined':
      return t('feedback.statusDeclined');
    case 'resolved':
      return t('feedback.statusResolved');
    default:
      return t('feedback.statusOpen');
  }
}
