import { Spinner } from '@do-epub-studio/ui';
import { Button, Modal } from '../../components/ui';
import { useTranslation } from '../../hooks/useTranslation';
import type {
  ApplyFeedbackData,
  ApplyFeedbackPreviewItem,
  ApplyFeedbackStatus,
} from '../../lib/api/author';

interface ApplyFeedbackModalProps {
  isOpen: boolean;
  items: ApplyFeedbackPreviewItem[];
  applied: ApplyFeedbackData | null;
  error: string | null;
  isApplying: boolean;
  canApply: boolean;
  onClose: () => void;
  onApply: () => void;
}

const STATUS_BADGE: Record<ApplyFeedbackStatus, string> = {
  exact: 'bg-background-tertiary text-foreground-muted',
  fuzzy: 'bg-semantic-warning/10 text-semantic-warning-text',
  'chapter-fallback': 'bg-semantic-warning/10 text-semantic-warning-text',
  unresolvable: 'bg-semantic-error/10 text-semantic-error-text',
  'not-accepted': 'bg-background-secondary text-foreground-muted',
};

const STATUS_LABEL: Record<
  ApplyFeedbackStatus,
  | 'creator.applyStatusExact'
  | 'creator.applyStatusFuzzy'
  | 'creator.applyStatusChapterFallback'
  | 'creator.applyStatusUnresolvable'
  | 'creator.applyStatusNotAccepted'
> = {
  exact: 'creator.applyStatusExact',
  fuzzy: 'creator.applyStatusFuzzy',
  'chapter-fallback': 'creator.applyStatusChapterFallback',
  unresolvable: 'creator.applyStatusUnresolvable',
  'not-accepted': 'creator.applyStatusNotAccepted',
};

export function ApplyFeedbackModal({
  isOpen,
  items,
  applied,
  error,
  isApplying,
  canApply,
  onClose,
  onApply,
}: ApplyFeedbackModalProps) {
  const { t } = useTranslation();

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('creator.applyPreviewTitle')} size="lg">
      {applied ? (
        <div className="space-y-4 py-4 text-center">
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="mx-auto h-12 w-12 text-semantic-success"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="m8 12 2.5 2.5L16 9" />
          </svg>
          <h3 className="text-lg font-bold text-foreground">{t('creator.applySuccessTitle')}</h3>
          <p className="text-sm text-foreground-muted">
            {t('creator.applySummary', {
              applied: String(applied.applied.length),
              skipped: String(applied.skipped.length),
            })}
          </p>
          {applied.skipped.length > 0 && (
            <ul className="mx-auto space-y-1 text-left text-xs text-foreground-muted">
              {applied.skipped.map((skipped) => (
                <li key={skipped.feedbackId}>
                  {skipped.feedbackId}: {skipped.reason}
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-center gap-3 pt-4">
            <Button onClick={onClose}>{t('creator.applyDone')}</Button>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="flex justify-center py-10">
          {error ? (
            <p role="alert" className="text-sm text-semantic-error-text">
              {error}
            </p>
          ) : (
            <Spinner />
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-foreground-muted">{t('creator.applyPreviewDescription')}</p>

          <ul className="space-y-3">
            {items.map((item) => (
              <li key={item.feedbackId} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-foreground-muted">{item.kind}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_BADGE[item.status]}`}>
                    {t(STATUS_LABEL[item.status])}
                  </span>
                </div>
                {item.chapterTitle && (
                  <p className="mt-1 text-xs text-foreground-muted">{item.chapterTitle}</p>
                )}
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <div className="rounded bg-background-secondary p-3 text-sm">
                    <p className="text-xs font-medium text-foreground-muted">
                      {t('creator.applyBefore')}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap">{item.beforeText ?? '—'}</p>
                  </div>
                  <div className="rounded border border-border bg-surface p-3 text-sm">
                    <p className="text-xs font-medium text-foreground-muted">
                      {t('creator.applyAfter')}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap">{item.afterText ?? '—'}</p>
                  </div>
                </div>
                {item.note && (
                  <p className="mt-2 text-xs text-foreground-muted">
                    <span className="font-medium">{t('creator.applyNote')}: </span>
                    {item.note}
                  </p>
                )}
              </li>
            ))}
          </ul>

          {error && (
            <div
              className="rounded bg-semantic-error/10 p-3 text-sm text-semantic-error-text"
              role="alert"
            >
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-4">
            <Button variant="ghost" onClick={onClose} disabled={isApplying}>
              {t('creator.applyCancel')}
            </Button>
            <Button
              onClick={onApply}
              isLoading={isApplying}
              loadingLabel={t('creator.applyApplying')}
              disabled={isApplying || !canApply}
            >
              {t('creator.applyConfirm')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
