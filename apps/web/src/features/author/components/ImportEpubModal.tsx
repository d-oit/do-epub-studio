import { Button, Modal } from '../../../components/ui';
import { useTranslation } from '../../../hooks/useTranslation';
import type { ImportEpubData } from '../../../lib/api/author';

interface ImportEpubModalProps {
  isOpen: boolean;
  onClose: () => void;
  draftVersion: number;
  importResult: ImportEpubData | null;
  importError: string | null;
  isImporting: boolean;
  onImport: () => void;
}

/**
 * Confirmation + result dialog for the "Import from published EPUB" action
 * (issue #1544). Importing replaces the current draft, so the confirmation
 * step states the draft version that will be replaced; the result step
 * summarizes chapters/assets imported and surfaces server warnings.
 */
export function ImportEpubModal({
  isOpen,
  onClose,
  draftVersion,
  importResult,
  importError,
  isImporting,
  onImport,
}: ImportEpubModalProps) {
  const { t } = useTranslation();

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('author.import.modalTitle')}>
      {importResult ? (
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
          <h3 className="text-lg font-bold text-foreground">{t('author.import.successTitle')}</h3>
          <p className="text-sm text-foreground-muted">
            {t('author.import.summary', {
              chapters: String(importResult.chaptersImported),
              assetsCreated: String(importResult.assetsCreated),
              assetsSkipped: String(importResult.assetsSkipped),
            })}
          </p>
          {importResult.warnings.length > 0 && (
            <div
              role="alert"
              className="rounded border border-border bg-background-secondary p-3 text-left text-xs text-foreground-muted"
            >
              <p className="font-medium text-foreground">{t('author.import.warningsTitle')}</p>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                {importResult.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-center gap-3 pt-4">
            <Button onClick={onClose}>{t('author.import.done')}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-foreground-muted">{t('author.import.description')}</p>

          <div className="rounded border border-border bg-surface p-3 text-sm">
            {t('author.import.replaceWarning', { draftVersion: String(draftVersion) })}
          </div>

          {importError && (
            <div
              className="rounded bg-semantic-error/10 p-3 text-sm text-semantic-error-text"
              role="alert"
            >
              {importError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-4">
            <Button variant="ghost" onClick={onClose} disabled={isImporting}>
              {t('author.import.cancel')}
            </Button>
            <Button
              onClick={onImport}
              isLoading={isImporting}
              loadingLabel={t('author.import.importing')}
            >
              {t('author.import.confirm')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
