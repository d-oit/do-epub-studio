import { useRef, useState, useCallback } from 'react';
import { useKeyboardShortcut } from '../../../../hooks/useKeyboardShortcut';
import { useFocusTrap } from '@do-epub-studio/ui';
import { IconButton, Tooltip, ConfirmDialog } from '../../../../components/ui';
import { useTranslation } from '../../../../hooks/useTranslation';
import { formatDate } from '../../../../lib/i18n-format';
import type { Bookmark } from '../../../../stores';

interface BookmarksPanelProps {
  isOpen: boolean;
  bookmarks: Bookmark[];
  onClose: () => void;
  onAddBookmark: () => void;
  onDeleteBookmark: (id: string) => Promise<void>;
  onNavigate: (bookmark: Bookmark) => void;
}

export function BookmarksPanel({
  isOpen,
  bookmarks,
  onClose,
  onAddBookmark,
  onDeleteBookmark,
  onNavigate,
}: BookmarksPanelProps) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(isOpen, panelRef);

  // F3: deletion is confirmed first, and a failed server delete surfaces an
  // error (the handler restores the bookmark). Escape closes the panel only
  // when the confirmation dialog is not open — the dialog handles it itself.
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useKeyboardShortcut('Escape', onClose, { enabled: isOpen && pendingDeleteId === null });

  const handleConfirmDelete = useCallback(() => {
    const id = pendingDeleteId;
    setPendingDeleteId(null);
    if (!id) return;
    setDeleteError(null);
    void (async () => {
      try {
        await onDeleteBookmark(id);
      } catch {
        setDeleteError(t('reader.bookmarks.deleteFailed'));
      }
    })();
  }, [pendingDeleteId, onDeleteBookmark, t]);

  if (!isOpen) return null;

  return (
    <aside
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="bookmarks-title"
      data-container-name="bookmarks-panel"
      className="cq cq--bookmarks-panel fixed inset-y-0 right-0 w-80 bg-background border-l border-border z-50 flex flex-col shadow-xl"
    >
      <div className="p-4 border-b border-border flex justify-between items-center">
        <h2 id="bookmarks-title" className="font-semibold">
          {t('reader.bookmarks.title')}
        </h2>
        <div className="flex items-center gap-2">
          <Tooltip content={t('reader.bookmarks.addTitle')}>
            <IconButton onClick={onAddBookmark} variant="ghost" aria-label={t('a11y.add_bookmark')}>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 4v16m8-8H4"
                />
              </svg>
            </IconButton>
          </Tooltip>
          <IconButton onClick={onClose} variant="ghost" aria-label={t('a11y.close')}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </IconButton>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {deleteError && (
          <div role="alert" className="mb-3 text-xs text-accent-error">
            {deleteError}
          </div>
        )}
        {bookmarks.length === 0 ? (
          <p className="text-sm text-foreground-muted text-center py-8">
            {t('reader.bookmarks.empty')}
          </p>
        ) : (
          <ul className="space-y-3 list-none p-0 m-0">
            {bookmarks.map((bookmark) => (
              <li
                key={bookmark.id}
                className="cq-bookmark-row p-3 rounded-lg border border-border hover:border-accent transition-colors flex flex-col"
              >
                <div className="flex items-start justify-between">
                  <button
                    onClick={() => {
                      onNavigate(bookmark);
                    }}
                    className="flex-1 text-left focus-visible:ring-2 focus-visible:ring-accent outline-none rounded-md px-1 -mx-1"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {bookmark.label || t('reader.bookmarks.untitled')}
                    </p>
                    <p className="text-xs text-foreground-muted mt-1">
                      {formatDate(new Date(bookmark.createdAt))}
                    </p>
                  </button>
                  <Tooltip content={t('a11y.delete_bookmark')}>
                    <IconButton
                      onClick={() => {
                        setPendingDeleteId(bookmark.id);
                      }}
                      variant="ghost"
                      className="text-foreground-muted hover:text-accent-error transition-colors"
                      aria-label={t('a11y.delete_bookmark')}
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                        />
                      </svg>
                    </IconButton>
                  </Tooltip>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        isOpen={pendingDeleteId !== null}
        title={t('reader.bookmarks.confirmDeleteTitle')}
        description={t('reader.bookmarks.confirmDeleteDescription')}
        confirmLabel={t('reader.bookmarks.confirmDelete')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={handleConfirmDelete}
        onCancel={() => setPendingDeleteId(null)}
      />
    </aside>
  );
}
