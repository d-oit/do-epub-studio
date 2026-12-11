import type { KeyboardEvent, RefObject } from 'react';
import { IconButton, Tooltip } from '../../../../components/ui';
import { LocaleSwitcher } from '../../../../components/LocaleSwitcher';
import type { TFn } from './toolbar-types';
import type { RenditionItem } from '@do-epub-studio/reader-core';
import { ARIA_HASPOPUP_DIALOG, MenuButton, MenuIcon } from './OverflowMenuItems';

interface OverflowMenuProps {
  isMenuOpen: boolean;
  isExportOpen: boolean;
  menuRef: RefObject<HTMLDivElement | null>;
  capabilities: { canComment?: boolean } | null;
  isFixedLayout: boolean;
  openCommentsCount: number;
  bookmarkCount: number;
  onToggleSearch: () => void;
  onToggleComments: () => void;
  onToggleBookmarks: () => void;
  onToggleInfo: () => void;
  onToggleFixedLayoutControls?: () => void;
  onToggleExport: () => void;
  onOpenPortability?: () => void;
  onToggleSettings: () => void;
  onLogout: () => void;
  onToggleNotifications?: () => void;
  hasMediaOverlays?: boolean;
  onToggleMediaOverlay?: () => void;
  renditions?: RenditionItem[];
  activeRendition?: RenditionItem | null;
  onSelectRendition?: (fullPath: string) => void;
  onToggleMenu: () => void;
  t: TFn;
}

export function OverflowMenu({
  isMenuOpen,
  isExportOpen,
  menuRef,
  capabilities,
  isFixedLayout,
  openCommentsCount,
  bookmarkCount,
  onToggleSearch,
  onToggleComments,
  onToggleBookmarks,
  onToggleInfo,
  onToggleFixedLayoutControls,
  onToggleExport,
  onOpenPortability,
  onToggleSettings,
  onLogout,
  onToggleNotifications,
  hasMediaOverlays,
  onToggleMediaOverlay,
  renditions,
  activeRendition,
  onSelectRendition,
  onToggleMenu,
  t,
}: OverflowMenuProps) {
  const close = (action: () => void) => () => {
    action();
    onToggleMenu();
  };

  // WAI-ARIA Menu Button Pattern: arrow-key navigation within role="menu"
  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const current = document.activeElement as HTMLElement;
    const idx = items.indexOf(current);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  return (
    <div className="cq-reader-toolbar-overflow relative" ref={menuRef}>
      <Tooltip content={t('reader.moreOptions')}>
        {/* B8: aria-haspopup="menu" matches the role="menu" popup below */}
        <IconButton
          id="reader-overflow-trigger"
          onClick={onToggleMenu}
          variant="ghost"
          aria-label={t('reader.moreOptions')}
          aria-expanded={isMenuOpen}
          aria-haspopup="menu"
        >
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
              d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z"
            />
          </svg>
        </IconButton>
      </Tooltip>

      {isMenuOpen && (
        <div className="absolute end-0 mt-2 w-56 max-w-[calc(100vw-1rem)] glass-panel rounded-xl shadow-xl border border-border p-2 z-[60] animate-scale-in">
          {/* B8: role="menu" + arrow-key navigation per WAI-ARIA Menu Button Pattern */}
          <div role="menu" className="flex flex-col gap-1" onKeyDown={handleMenuKeyDown}>
            <MenuButton icon="search" onClick={close(onToggleSearch)} label={t('reader.search')} />
            {capabilities?.canComment && (
              <MenuButton
                icon="comments"
                onClick={close(onToggleComments)}
                badge={openCommentsCount}
                label={t('annotation.comment')}
                ariaLabel={
                  openCommentsCount > 0
                    ? t('annotation.comment_with_count', { count: openCommentsCount })
                    : t('annotation.comment')
                }
              />
            )}
            <MenuButton
              icon="notifications"
              strokeWidth={1.5}
              onClick={close(onToggleNotifications ?? (() => {}))}
              label={t('notifications.title')}
            />
            <MenuButton
              icon="bookmarks"
              onClick={close(onToggleBookmarks)}
              badge={bookmarkCount}
              label={t('reader.bookmarks')}
              ariaLabel={
                bookmarkCount > 0
                  ? t('reader.bookmarks_with_count', { count: bookmarkCount })
                  : t('reader.bookmarks')
              }
            />
            <MenuButton icon="info" onClick={close(onToggleInfo)} label={t('reader.aboutBook')} />
            {hasMediaOverlays && onToggleMediaOverlay && (
              <MenuButton
                icon="mediaOverlay"
                onClick={close(onToggleMediaOverlay)}
                label={t('reader.mediaOverlay.title')}
              />
            )}
            {renditions && renditions.length > 1 && (
              <div className="py-1 border-t border-border mt-1">
                <div className="px-3 py-1 text-xs font-semibold text-foreground-muted">
                  {t('reader.renditions.title')}
                </div>
                {renditions.map((item) => {
                  const isSelected =
                    activeRendition?.fullPath === item.fullPath ||
                    (!activeRendition && item.isDefault);
                  return (
                    <button
                      key={item.fullPath}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={close(() => onSelectRendition?.(item.fullPath))}
                      className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors text-left ${
                        isSelected
                          ? 'font-semibold text-foreground bg-muted/60'
                          : 'text-foreground-muted hover:bg-background-secondary'
                      }`}
                    >
                      <span>{item.label}</span>
                      {isSelected && <MenuIcon name="check" className="w-4 h-4 text-accent" />}
                    </button>
                  );
                })}
              </div>
            )}
            {isFixedLayout && onToggleFixedLayoutControls && (
              <MenuButton
                icon="fixedLayout"
                onClick={close(onToggleFixedLayoutControls)}
                label={t('reader.fixedLayout.title')}
              />
            )}
            <MenuButton
              icon="export"
              onClick={close(onToggleExport)}
              label={t('reader.exportNotes')}
              ariaHaspopup={ARIA_HASPOPUP_DIALOG}
              ariaExpanded={isExportOpen}
            />
            {onOpenPortability && (
              <MenuButton
                icon="portability"
                onClick={close(onOpenPortability)}
                label={t('portability.title')}
              />
            )}
            <MenuButton
              icon="settings"
              onClick={close(onToggleSettings)}
              label={t('reader.settings')}
            />
            <div className="h-px bg-border my-1" />
            <div className="px-3 py-2">
              <LocaleSwitcher />
            </div>
            <div className="h-px bg-border my-1" />
            <MenuButton
              icon="logout"
              onClick={close(onLogout)}
              label={t('reader.signOut')}
              className="text-accent-error hover:bg-accent-error/10"
            />
          </div>
        </div>
      )}
    </div>
  );
}
