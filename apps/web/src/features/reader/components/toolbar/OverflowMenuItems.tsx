import type { ReactNode } from 'react';
import type { RenditionItem } from '@do-epub-studio/reader-core';
import type { TFn } from './toolbar-types';

const ITEM_CLASS =
  'flex items-center gap-3 px-3 py-2 text-sm text-foreground hover:bg-background-secondary rounded-lg transition-colors text-left';
const ITEM_WITH_BADGE_CLASS =
  'flex items-center justify-between px-3 py-2 text-sm text-foreground hover:bg-background-secondary rounded-lg transition-colors text-left';
const ITEM_DANGER_CLASS =
  'flex items-center gap-3 px-3 py-2 text-sm text-accent-error hover:bg-accent-error/10 rounded-lg transition-colors text-left';

interface OverflowMenuItemProps {
  label: string;
  onClick: () => void;
  icon: ReactNode;
  /** When provided, renders the count badge (and the badge-aware layout). */
  badge?: number;
  variant?: 'default' | 'danger';
  ariaLabel?: string;
  ariaExpanded?: boolean;
  ariaHasPopup?: 'dialog' | boolean;
  buttonType?: 'button';
}

export function OverflowMenuItem({
  label,
  onClick,
  icon,
  badge,
  variant = 'default',
  ariaLabel,
  ariaExpanded,
  ariaHasPopup,
  buttonType,
}: OverflowMenuItemProps) {
  const withBadge = typeof badge === 'number';
  return (
    <button
      {...(buttonType ? { type: buttonType } : {})}
      role="menuitem"
      onClick={onClick}
      className={
        variant === 'danger' ? ITEM_DANGER_CLASS : withBadge ? ITEM_WITH_BADGE_CLASS : ITEM_CLASS
      }
      {...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {})}
      {...(ariaExpanded !== undefined ? { 'aria-expanded': ariaExpanded } : {})}
      {...(ariaHasPopup !== undefined ? { 'aria-haspopup': ariaHasPopup } : {})}
    >
      {withBadge ? (
        <>
          <div className="flex items-center gap-3">
            {icon}
            <span aria-hidden="true">{label}</span>
          </div>
          {badge > 0 && (
            <span
              className="w-5 h-5 bg-primary-700 text-background text-[10px] rounded-full flex items-center justify-center font-bold"
              aria-hidden="true"
            >
              {badge}
            </span>
          )}
        </>
      ) : (
        <>
          {icon}
          {label}
        </>
      )}
    </button>
  );
}

interface RenditionsMenuSectionProps {
  renditions: RenditionItem[];
  activeRendition?: RenditionItem | null;
  onSelectRendition?: (fullPath: string) => void;
  /** Closes the menu after a rendition is selected. */
  onClose: () => void;
  t: TFn;
}

export function RenditionsMenuSection({
  renditions,
  activeRendition,
  onSelectRendition,
  onClose,
  t,
}: RenditionsMenuSectionProps) {
  return (
    <div className="py-1 border-t border-border mt-1">
      <div className="px-3 py-1 text-xs font-semibold text-foreground-muted">
        {t('reader.renditions.title')}
      </div>
      {renditions.map((item) => {
        const isSelected =
          activeRendition?.fullPath === item.fullPath || (!activeRendition && item.isDefault);
        return (
          <button
            key={item.fullPath}
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            onClick={() => {
              onSelectRendition?.(item.fullPath);
              onClose();
            }}
            className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors text-left ${
              isSelected
                ? 'font-semibold text-foreground bg-muted/60'
                : 'text-foreground-muted hover:bg-background-secondary'
            }`}
          >
            <span>{item.label}</span>
            {isSelected && (
              <svg
                className="w-4 h-4 text-accent"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            )}
          </button>
        );
      })}
    </div>
  );
}
