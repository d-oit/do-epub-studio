import type { AriaAttributes, ReactNode } from 'react';
// ARIA enumerated value; kept as a constant to satisfy i18next/no-literal-string
export const ARIA_HASPOPUP_DIALOG = 'dialog';

type IconName =
  | 'search'
  | 'comments'
  | 'notifications'
  | 'bookmarks'
  | 'info'
  | 'mediaOverlay'
  | 'fixedLayout'
  | 'export'
  | 'portability'
  | 'settings'
  | 'logout'
  | 'check';

const ICON_PATHS: Record<IconName, readonly string[]> = {
  search: ['M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z'],
  comments: [
    'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z',
  ],
  notifications: [
    'M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0',
  ],
  bookmarks: ['M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z'],
  info: ['M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z'],
  mediaOverlay: [
    'M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z',
  ],
  fixedLayout: [
    'M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4',
  ],
  export: [
    'M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  ],
  portability: ['M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4'],
  settings: [
    'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z',
    'M15 12a3 3 0 11-6 0 3 3 0 016 0z',
  ],
  logout: [
    'M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1',
  ],
  check: ['M5 13l4 4L19 7'],
};

interface MenuIconProps {
  name: IconName;
  className?: string;
  strokeWidth?: number;
}

export function MenuIcon({ name, className, strokeWidth }: MenuIconProps) {
  return (
    <svg
      className={className ?? 'w-4 h-4'}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {ICON_PATHS[name].map((d, index) => (
        <path
          key={index}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={strokeWidth ?? 2}
          d={d}
        />
      ))}
    </svg>
  );
}

interface MenuButtonProps {
  icon: IconName;
  onClick: () => void;
  label: ReactNode;
  ariaLabel?: string;
  badge?: number;
  ariaHaspopup?: AriaAttributes['aria-haspopup'];
  ariaExpanded?: boolean;
  strokeWidth?: number;
  className?: string;
}

export function MenuButton({
  icon,
  onClick,
  label,
  ariaLabel,
  badge,
  ariaHaspopup,
  ariaExpanded,
  strokeWidth,
  className,
}: MenuButtonProps) {
  const hasBadge = badge !== undefined;
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={ariaLabel}
      aria-haspopup={ariaHaspopup}
      aria-expanded={ariaExpanded}
      onClick={onClick}
      className={`flex items-center gap-3 px-3 py-2 text-sm text-foreground hover:bg-background-secondary rounded-lg transition-colors text-left ${
        hasBadge ? 'justify-between ' : ''
      }${className ?? ''}`}
    >
      {hasBadge ? (
        <>
          <div className="flex items-center gap-3">
            <MenuIcon name={icon} strokeWidth={strokeWidth} />
            <span aria-hidden="true">{label}</span>
          </div>
          {typeof badge === 'number' && badge > 0 && (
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
          <MenuIcon name={icon} strokeWidth={strokeWidth} />
          {label}
        </>
      )}
    </button>
  );
}
