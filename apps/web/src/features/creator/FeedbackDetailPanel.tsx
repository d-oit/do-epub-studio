import { useTranslation } from '../../hooks/useTranslation';
import type { FeedbackItem } from '../../lib/api/feedback';
import type { Disposition } from '../../lib/api/creator';
import { ApplyToDraftButton } from './ApplyToDraftButton';
import { ANCHOR_STATE_LABEL, statusLabel } from './feedback-labels';

interface FeedbackDetailPanelProps {
  item: FeedbackItem;
  replyText: string;
  onReplyTextChange: (value: string) => void;
  onSendReply: () => void;
  onSetDisposition: (disposition: Disposition) => void;
  bookId: string | undefined;
  sessionToken: string | null;
  canAuthor: boolean;
}

/**
 * Right-hand detail pane of the creator feedback workspace: provenance, body,
 * replies, and the disposition/apply actions for the selected item.
 */
export function FeedbackDetailPanel({
  item,
  replyText,
  onReplyTextChange,
  onSendReply,
  onSetDisposition,
  bookId,
  sessionToken,
  canAuthor,
}: FeedbackDetailPanelProps) {
  const { t } = useTranslation();

  return (
    <article>
      <h2 className="text-sm text-foreground-muted">
        {item.kind} · {item.category} · {statusLabel(t, item.status)}
      </h2>
      <section
        aria-label={t('creator.referencesLabel')}
        className="mt-2 rounded-lg bg-background-secondary p-3 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
          <span
            aria-label={t(ANCHOR_STATE_LABEL[item.anchorState ?? 'unresolved'])}
            className={`rounded-full px-2 py-0.5 ${item.anchorState === 'resolved' ? 'bg-background-tertiary' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'}`}
          >
            {t(ANCHOR_STATE_LABEL[item.anchorState ?? 'unresolved'])}
          </span>
          {item.referencesDrifted && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">
              {t('ref.revisionDrifted')}
            </span>
          )}
        </div>
        {item.anchor.chapterRef && (
          <p>{`${t('creator.referencesLabel')}: ${item.anchor.chapterRef}`}</p>
        )}
        {item.anchor.cfi && <p className="break-all font-mono text-xs">{item.anchor.cfi}</p>}
        {item.anchor.selectedText && (
          <blockquote className="mt-1 border-l-2 border-accent pl-2">
            {item.anchor.selectedText}
          </blockquote>
        )}
      </section>
      <p className="mt-3 text-sm">{item.body}</p>
      {item.proposedText && (
        <p className="mt-2 text-sm">
          <span className="font-medium">{t('creator.proposedLabel')}: </span>
          {item.proposedText}
        </p>
      )}

      {item.replies.length > 0 && (
        <ul className="mt-3 space-y-1 border-l-2 border-border pl-3">
          {item.replies.map((reply) => (
            <li key={reply.id} className="text-sm">
              <span className="text-xs text-foreground-muted">{reply.authorRole} · </span>
              {reply.body}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex gap-2">
        <input
          value={replyText}
          onChange={(e) => onReplyTextChange(e.target.value)}
          placeholder={t('creator.replyPlaceholder')}
          aria-label={t('creator.replyPlaceholder')}
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1 text-sm"
        />
        <button
          type="button"
          onClick={onSendReply}
          disabled={!replyText.trim()}
          className="rounded-lg bg-accent px-3 py-1 text-sm text-white disabled:opacity-50"
        >
          {t('feedback.submit')}
        </button>
      </div>

      {item.status !== 'withdrawn' && (
        <div className="mt-3 flex flex-wrap gap-2">
          {item.kind === 'suggestion' && item.status === 'open' && (
            <>
              <button
                type="button"
                onClick={() => onSetDisposition('accepted')}
                className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-background-secondary"
              >
                {t('creator.accept')}
              </button>
              <button
                type="button"
                onClick={() => onSetDisposition('declined')}
                className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-background-secondary"
              >
                {t('creator.decline')}
              </button>
            </>
          )}
          {item.kind === 'comment' && item.status === 'open' && (
            <button
              type="button"
              onClick={() => onSetDisposition('resolved')}
              className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-background-secondary"
            >
              {t('creator.resolve')}
            </button>
          )}
          {item.status === 'accepted' && canAuthor && (
            <ApplyToDraftButton bookId={bookId} sessionToken={sessionToken} ids={[item.id]}>
              {t('creator.applyToDraft')}
            </ApplyToDraftButton>
          )}
          {item.status !== 'open' && (
            <button
              type="button"
              onClick={() => onSetDisposition('open')}
              className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-background-secondary"
            >
              {t('creator.reopen')}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
