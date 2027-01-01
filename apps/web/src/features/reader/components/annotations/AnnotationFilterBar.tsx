import { useTranslation } from '../../../../hooks/useTranslation';
import type { AnnotationFilterState } from './useAnnotationFilter';

interface AnnotationFilterBarProps {
  filter: AnnotationFilterState;
  onFilterChange: (filter: AnnotationFilterState) => void;
  availableColors: string[];
  resultCount: number;
  totalCount: number;
}

/**
 * Search and color filter bar for the annotations panel. Extracted from
 * CommentsPanel to stay within the 500-line component budget (#1694).
 */
export function AnnotationFilterBar({
  filter,
  onFilterChange,
  availableColors,
  resultCount,
  totalCount,
}: AnnotationFilterBarProps) {
  const { t } = useTranslation();

  const hasActiveFilter =
    filter.searchText.length > 0 || filter.colorFilter !== null || filter.unanchoredOnly;

  return (
    <div className="space-y-2 pb-3 border-b border-border">
      {/* Text search input */}
      <div className="relative">
        <input
          type="search"
          value={filter.searchText}
          onChange={(e) => onFilterChange({ ...filter, searchText: e.target.value })}
          placeholder={t('annotation.searchPlaceholder')}
          aria-label={t('annotation.searchLabel')}
          className="w-full px-3 py-1.5 text-sm rounded border border-border bg-background text-foreground placeholder:text-foreground-muted focus:outline-none focus:ring-1 focus:ring-accent"
        />
        {filter.searchText && (
          <button
            type="button"
            onClick={() => onFilterChange({ ...filter, searchText: '' })}
            aria-label={t('annotation.clearSearch')}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-muted hover:text-foreground"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        )}
      </div>

      {/* Color filter chips */}
      {availableColors.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t('annotation.colorFilter')}
        >
          <button
            type="button"
            onClick={() => onFilterChange({ ...filter, colorFilter: null })}
            className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
              filter.colorFilter === null
                ? 'bg-accent text-white'
                : 'bg-background-secondary text-foreground-muted hover:text-foreground'
            }`}
            aria-pressed={filter.colorFilter === null}
          >
            {t('annotation.allColors')}
          </button>
          {availableColors.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() =>
                onFilterChange({
                  ...filter,
                  colorFilter: filter.colorFilter === color ? null : color,
                })
              }
              className={`px-2 py-0.5 rounded text-xs font-medium transition-colors flex items-center gap-1 ${
                filter.colorFilter === color
                  ? 'bg-accent text-white'
                  : 'bg-background-secondary text-foreground-muted hover:text-foreground'
              }`}
              aria-pressed={filter.colorFilter === color}
              aria-label={t('annotation.filterByColor', { color })}
            >
              <span
                className="w-3 h-3 rounded-full border border-border"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              {color}
            </button>
          ))}
        </div>
      )}

      {/* Result count when filtering */}
      {hasActiveFilter && (
        <p className="text-xs text-foreground-muted" role="status">
          {t('annotation.filterResultCount', { count: resultCount, total: totalCount })}
        </p>
      )}
    </div>
  );
}
