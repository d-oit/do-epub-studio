import { useMemo } from 'react';
import type { AuthorPublication } from '@do-epub-studio/shared';
import { auditAuthorPublicationAccessibility } from '@do-epub-studio/reader-core/packager';
import { useTranslation } from '../../../hooks/useTranslation';

interface AccessibilityAuditPanelProps {
  publication: AuthorPublication;
}

export function AccessibilityAuditPanel({ publication }: AccessibilityAuditPanelProps) {
  const { t } = useTranslation();
  const audit = useMemo(() => auditAuthorPublicationAccessibility(publication), [publication]);
  const warningCount = audit.advisories.filter((item) => item.severity === 'warning').length;

  return (
    <section
      aria-label={t('author.publish.a11y.heading')}
      className="space-y-2 rounded border border-border bg-surface p-3 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-foreground">{t('author.publish.a11y.heading')}</h3>
        <span className="text-xs text-foreground-muted">{audit.baseline}</span>
      </div>

      <p className="text-xs text-foreground-muted">{t('author.publish.a11y.notCertification')}</p>

      {audit.advisories.length === 0 ? (
        <p className="text-xs text-semantic-success-text">{t('author.publish.a11y.clean')}</p>
      ) : (
        <ul className="space-y-1.5 text-xs">
          {audit.advisories.map((advisory, index) => (
            <li
              key={`${advisory.code}-${advisory.chapterId ?? 'pub'}-${index}`}
              className={
                advisory.severity === 'warning'
                  ? 'rounded bg-semantic-warning/10 px-2 py-1.5 text-foreground'
                  : 'rounded bg-background-secondary px-2 py-1.5 text-foreground-muted'
              }
            >
              {advisory.detail}
            </li>
          ))}
        </ul>
      )}

      {warningCount > 0 && (
        <p className="text-xs text-foreground-muted">
          {t('author.publish.a11y.warningSummary', { count: warningCount })}
        </p>
      )}
    </section>
  );
}
