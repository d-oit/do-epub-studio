import { useState, useCallback, useMemo, useRef, Fragment } from 'react';
import { useKeyboardShortcut } from '../../../../hooks/useKeyboardShortcut';
import { Tabs, type TabItem, useFocusTrap } from '@do-epub-studio/ui';
import { IconButton } from '../../../../components/ui';
import type { Comment, Highlight } from '../../../../stores';
import { useTranslation } from '../../../../hooks/useTranslation';
import type { SupportedLocale } from '../../../../stores/locale';
import { CommentItem } from './CommentItem';
import { HighlightItem } from './HighlightItem';
import { VirtualList } from '../../../../components/VirtualList';
import type { FeedbackItem } from '../../../../lib/api/feedback';
import { FeedbackPanel } from './FeedbackPanel';
import { AnnotationFilterBar } from './AnnotationFilterBar';
import {
  useAnnotationFilter,
  extractHighlightColors,
  DEFAULT_FILTER_STATE,
  type AnnotationFilterState,
} from './useAnnotationFilter';

interface CommentsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  comments: Comment[];
  highlights: Highlight[];
  feedbackItems?: FeedbackItem[];
  feedbackLoadError?: boolean;
  canContribute?: boolean;
  onWithdrawFeedback?: (id: string) => void;
  onRetryFeedback?: (draftItemId: string) => void;
  onReplyFeedback?: (id: string, text: string) => void;
  onResolveComment: (commentId: string) => Promise<void>;
  onReplyToComment: (commentId: string, text: string) => Promise<void>;
  onEditComment: (commentId: string, text: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onEditHighlight: (highlightId: string, note: string) => Promise<void>;
  onDeleteHighlight: (highlightId: string) => Promise<void>;
  onNavigateToAnnotation: (chapterRef: string, cfiRange?: string) => void;
  currentChapter: string | null;
  locale: SupportedLocale;
}

// Comments are variable-height cards (short one-liners to multi-paragraph
// replies), so we never virtualize them — non-virtual rendering avoids
// overlap and truncation issues. Highlights are more uniform and safe to
// virtualize above this threshold.
const HIGHLIGHT_VIRTUALIZE_THRESHOLD = 30;
const HIGHLIGHT_ITEM_HEIGHT = 96; // px-3 py-2 + multi-line note preview

export function CommentsPanel({
  isOpen,
  onClose,
  comments,
  highlights,
  onResolveComment,
  onReplyToComment,
  onEditComment,
  onDeleteComment,
  onEditHighlight,
  onDeleteHighlight,
  onNavigateToAnnotation,
  currentChapter,
  feedbackItems = [],
  feedbackLoadError = false,
  canContribute = false,
  onWithdrawFeedback,
  onRetryFeedback,
  onReplyFeedback,
}: CommentsPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(isOpen, panelRef);
  useKeyboardShortcut('Escape', onClose, { enabled: isOpen });

  const { t } = useTranslation();

  const [activeTab, setActiveTab] = useState<'comments' | 'highlights' | 'feedback'>('comments');
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editingHighlight, setEditingHighlight] = useState<string | null>(null);
  const [highlightNote, setHighlightNote] = useState('');

  const [filter, setFilter] = useState<AnnotationFilterState>(DEFAULT_FILTER_STATE);
  // F7: mutation failures surface here (inline alert, same pattern as
  // CommentInput) and editors stay open with the user's text intact.
  const [mutationError, setMutationError] = useState<string | null>(null);

  const handleReply = useCallback(
    (commentId: string) => {
      if (!replyText.trim()) return;
      setMutationError(null);
      void (async () => {
        try {
          await onReplyToComment(commentId, replyText);
          setReplyText('');
          setReplyingTo(null);
        } catch {
          setMutationError(t('comment.error.replyFailed'));
        }
      })();
    },
    [replyText, onReplyToComment, t],
  );

  const handleEdit = useCallback(
    (commentId: string) => {
      if (!editText.trim()) return;
      setMutationError(null);
      void (async () => {
        try {
          await onEditComment(commentId, editText);
          setEditText('');
          setEditingComment(null);
        } catch {
          setMutationError(t('comment.error.editFailed'));
        }
      })();
    },
    [editText, onEditComment, t],
  );

  const handleEditHighlight = useCallback(
    (highlightId: string) => {
      setMutationError(null);
      void (async () => {
        try {
          await onEditHighlight(highlightId, highlightNote);
          setHighlightNote('');
          setEditingHighlight(null);
        } catch {
          setMutationError(t('highlight.error.editFailed'));
        }
      })();
    },
    [highlightNote, onEditHighlight, t],
  );

  const handleResolveComment = useCallback(
    (commentId: string) => {
      setMutationError(null);
      void (async () => {
        try {
          await onResolveComment(commentId);
        } catch {
          setMutationError(t('comment.error.resolveFailed'));
        }
      })();
    },
    [onResolveComment, t],
  );

  const handleDeleteComment = useCallback(
    (commentId: string) => {
      setMutationError(null);
      void (async () => {
        try {
          await onDeleteComment(commentId);
        } catch {
          setMutationError(t('comment.error.deleteFailed'));
        }
      })();
    },
    [onDeleteComment, t],
  );

  const handleDeleteHighlight = useCallback(
    (highlightId: string) => {
      setMutationError(null);
      void (async () => {
        try {
          await onDeleteHighlight(highlightId);
        } catch {
          setMutationError(t('highlight.error.deleteFailed'));
        }
      })();
    },
    [onDeleteHighlight, t],
  );

  const {
    filteredComments,
    filteredHighlights,
    openComments,
    resolvedComments,
    unanchoredComments,
  } = useAnnotationFilter(comments, highlights, filter);
  const availableColors = useMemo(() => extractHighlightColors(highlights), [highlights]);

  const renderComment = useCallback(
    (comment: Comment) => (
      <CommentItem
        comment={comment}
        isCurrentChapter={currentChapter === comment.chapterRef}
        replyingTo={replyingTo}
        replyText={replyText}
        setReplyingTo={setReplyingTo}
        setReplyText={setReplyText}
        handleReply={handleReply}
        editingComment={editingComment}
        editText={editText}
        setEditingComment={setEditingComment}
        setEditText={setEditText}
        handleEdit={handleEdit}
        onResolve={handleResolveComment}
        onDelete={handleDeleteComment}
        onNavigate={() => {
          onNavigateToAnnotation(comment.chapterRef || '', comment.cfiRange || undefined);
        }}
        t={t}
      />
    ),
    [
      currentChapter,
      replyingTo,
      replyText,
      editingComment,
      editText,
      handleReply,
      handleEdit,
      handleResolveComment,
      handleDeleteComment,
      onNavigateToAnnotation,
      t,
    ],
  );

  const renderHighlight = useCallback(
    (highlight: Highlight) => (
      <HighlightItem
        highlight={highlight}
        isCurrentChapter={currentChapter === highlight.chapterRef}
        editingHighlight={editingHighlight}
        highlightNote={highlightNote}
        setEditingHighlight={setEditingHighlight}
        setHighlightNote={setHighlightNote}
        onEdit={handleEditHighlight}
        onDelete={handleDeleteHighlight}
        onNavigate={() => {
          onNavigateToAnnotation(highlight.chapterRef || '', highlight.cfiRange || undefined);
        }}
      />
    ),
    [
      currentChapter,
      editingHighlight,
      highlightNote,
      handleEditHighlight,
      handleDeleteHighlight,
      onNavigateToAnnotation,
    ],
  );

  const tabItems: TabItem[] = useMemo(
    () => [
      {
        id: 'comments',
        label: `${t('annotation.comment')} (${openComments.length})`,
        content: (
          <div className="space-y-4">
            {unanchoredComments.length > 0 && (
              <div className="flex items-center gap-1.5 pb-2 border-b border-border">
                <button
                  type="button"
                  onClick={() => setFilter({ ...filter, unanchoredOnly: false })}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    !filter.unanchoredOnly
                      ? 'bg-accent text-white'
                      : 'bg-background-secondary text-foreground-muted hover:text-foreground'
                  }`}
                >
                  {t('comment.status.open')} ({openComments.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilter({ ...filter, unanchoredOnly: true })}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    filter.unanchoredOnly
                      ? 'bg-accent text-white'
                      : 'bg-background-secondary text-foreground-muted hover:text-foreground'
                  }`}
                >
                  {t('comment.unanchoredFilter')} ({unanchoredComments.length})
                </button>
              </div>
            )}
            {filter.unanchoredOnly ? (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-foreground-muted uppercase mb-3">
                  {t('comment.unanchoredFilter')}
                </h3>
                {unanchoredComments.map((comment) => (
                  <Fragment key={comment.id}>{renderComment(comment)}</Fragment>
                ))}
              </div>
            ) : (
              <>
                {openComments.length === 0 && resolvedComments.length === 0 && (
                  <p className="text-sm text-foreground-muted text-center py-8">
                    {t('comment.noComments')}
                  </p>
                )}
                {openComments.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold text-foreground-muted uppercase mb-3">
                      {t('comment.status.open')}
                    </h3>
                    <div className="space-y-3">
                      {openComments.map((comment) => (
                        <Fragment key={comment.id}>{renderComment(comment)}</Fragment>
                      ))}
                    </div>
                  </div>
                )}
                {resolvedComments.length > 0 && (
                  <div className="mt-6">
                    <h3 className="text-xs font-semibold text-foreground-muted uppercase mb-3">
                      {t('comment.status.resolved')}
                    </h3>
                    <div className="space-y-3">
                      {resolvedComments.map((comment) => (
                        <Fragment key={comment.id}>{renderComment(comment)}</Fragment>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        ),
      },
      {
        id: 'highlights',
        label: `${t('annotation.highlight')} (${filteredHighlights.length})`,
        content: (
          <div className="space-y-3">
            {filteredHighlights.length === 0 && (
              <p className="text-sm text-foreground-muted text-center py-8">
                {t('highlight.noHighlights')}
              </p>
            )}
            {filteredHighlights.length > 0 &&
              (filteredHighlights.length > HIGHLIGHT_VIRTUALIZE_THRESHOLD ? (
                <VirtualList
                  items={filteredHighlights}
                  itemHeight={HIGHLIGHT_ITEM_HEIGHT}
                  className="h-full"
                  renderItem={renderHighlight}
                  // codacy-suppress-next-line ESLint8_eslint_i18next/no-literal-string -- rule exists in project ESLint; Codacy lacks i18next plugin
                  // eslint-disable-next-line i18next/no-literal-string -- React camelCase aria attribute; ignoreAttribute config doesn't cover kebab-case
                  ariaLabel="Highlights"
                />
              ) : (
                filteredHighlights.map((highlight) => (
                  <Fragment key={highlight.id}>{renderHighlight(highlight)}</Fragment>
                ))
              ))}
          </div>
        ),
      },
      ...(canContribute
        ? [
            {
              id: 'feedback',
              label: `${t('feedback.myFeedback')} (${feedbackItems.length})`,
              content: (
                <FeedbackPanel
                  items={feedbackItems}
                  loadError={feedbackLoadError}
                  onWithdraw={(id) => void onWithdrawFeedback?.(id)}
                  onRetry={(draftItemId) => void onRetryFeedback?.(draftItemId)}
                  onReply={(id, text) => void onReplyFeedback?.(id, text)}
                  onNavigateToAnchor={onNavigateToAnnotation}
                />
              ),
            },
          ]
        : []),
    ],
    [
      openComments,
      resolvedComments,
      unanchoredComments,
      filter,
      filteredHighlights,
      t,
      renderComment,
      renderHighlight,
      canContribute,
      feedbackItems,
      feedbackLoadError,
      onWithdrawFeedback,
      onRetryFeedback,
      onReplyFeedback,
      onNavigateToAnnotation,
    ],
  );

  if (!isOpen) return null;

  return (
    <aside
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="comments-title"
      className="fixed inset-y-0 right-0 w-80 bg-background border-l border-border z-50 flex flex-col shadow-xl"
    >
      <div className="p-4 border-b border-border flex justify-between items-center shrink-0">
        <h2 id="comments-title" className="font-semibold">
          {t('comment.plural')}
        </h2>
        <IconButton onClick={onClose} variant="ghost" aria-label={t('a11y.close')}>
          <svg
            className="w-5 h-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </IconButton>
      </div>

      {mutationError && (
        <div role="alert" className="mx-4 mt-3 text-xs text-accent-error">
          {mutationError}
        </div>
      )}

      <div className="px-4 pt-3 shrink-0">
        <AnnotationFilterBar
          filter={filter}
          onFilterChange={setFilter}
          availableColors={availableColors}
          resultCount={filteredComments.length + filteredHighlights.length}
          totalCount={comments.length + highlights.length}
        />
      </div>

      <Tabs
        items={tabItems}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as 'comments' | 'highlights' | 'feedback')}
        ariaLabel={t('comment.plural')}
        className="flex-1 flex flex-col min-h-0"
        tabpanelClassName="flex-1 overflow-y-auto p-4 pt-4" /* eslint-disable-line i18next/no-literal-string -- Tailwind CSS class string */
      />
    </aside>
  );
}
