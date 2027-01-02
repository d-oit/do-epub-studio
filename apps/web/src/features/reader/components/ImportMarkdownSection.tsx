import { useRef, useState } from 'react';
import { Button } from '../../../components/ui';
import { useTranslation } from '../../../hooks/useTranslation';
import {
  useImportNotes,
  type ImportConfirmResult,
  type ImportPreviewResult,
} from '../hooks/useImportNotes';
import { useAuthStore } from '../../../stores/auth';
import type { ImportPreview } from '../lib/import-notes-preview';
import type { TranslationKeys } from '../../../i18n';

interface ImportMarkdownSectionProps {
  /** Called after a fully successful import so the panel can close. */
  onImported: () => void;
}

const FAILURE_MESSAGE_KEY: Record<
  'too_large' | 'empty' | 'invalid_format' | 'unsupported_version' | 'stale',
  TranslationKeys
> = {
  too_large: 'reader.import.tooLarge',
  empty: 'reader.import.empty',
  invalid_format: 'reader.import.invalidFormat',
  unsupported_version: 'reader.import.unsupportedVersion',
  stale: 'reader.import.stale',
};

function countsOf(preview: ImportPreview): {
  key: TranslationKeys;
  params: Record<string, string | number>;
}[] {
  const c = preview.counts;
  return [
    {
      key: 'reader.import.countsNew',
      params: { count: c.new },
    },
    {
      key: 'reader.import.countsUnchanged',
      params: { count: c.unchanged },
    },
    {
      key: 'reader.import.countsConflicting',
      params: { count: c.conflicting },
    },
    {
      key: 'reader.import.countsUnanchored',
      params: { count: c.unanchored },
    },
    {
      key: 'reader.import.countsRejected',
      params: { count: c.rejected },
    },
  ];
}

/**
 * Import mode of the exclusive notes panel (issue #1620). Reads a Markdown
 * notes export locally (works offline), shows a non-mutating preview bound to
 * the current book and session, and applies only after an explicit confirm.
 */
export function ImportMarkdownSection({ onImported }: ImportMarkdownSectionProps) {
  const { t } = useTranslation();
  const { previewNotesFile, confirmImport } = useImportNotes();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  const [mappingConfirmed, setMappingConfirmed] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [confirmResult, setConfirmResult] = useState<ImportConfirmResult | null>(null);
  const [readFailed, setReadFailed] = useState(false);

  const hasSession = useAuthStore((s) => Boolean(s.bookId && s.sessionToken));

  async function handleFileChange(file: File | undefined): Promise<void> {
    setReadFailed(false);
    setConfirmResult(null);
    setMappingConfirmed(false);
    setPreview(null);
    setFileName(file?.name ?? null);
    if (!file) return;
    try {
      setPreview(await previewNotesFile(file));
    } catch {
      setReadFailed(true);
    }
  }

  async function handleConfirm(): Promise<void> {
    if (!preview?.ok || isImporting) return;
    setIsImporting(true);
    try {
      const outcome = await confirmImport(preview.parsed);
      setConfirmResult(outcome);
      if (!outcome.stale && !outcome.interrupted && outcome.failures.length === 0) {
        onImported();
      }
    } finally {
      setIsImporting(false);
    }
  }

  const okPreview = preview?.ok ? preview.preview : null;
  const failureReason = preview && !preview.ok ? preview.reason : null;
  const mismatch = okPreview?.bookIdStatus === 'mismatch';
  const needsMapping = okPreview?.requiresExplicitMapping === true;
  const confirmAllowed =
    Boolean(okPreview) &&
    !mismatch &&
    okPreview !== null &&
    (okPreview?.applicable.length ?? 0) > 0 &&
    (!needsMapping || mappingConfirmed);

  const total = okPreview ? okPreview.counts.new : 0;

  return (
    <div className="flex flex-col gap-4" data-container-name="reader-import-markdown">
      <p className="text-sm text-foreground-muted">{t('reader.import.description')}</p>

      <div className="flex flex-col gap-2">
        <input
          ref={fileInputRef}
          id="reader-import-markdown-file"
          type="file"
          accept=".md,.markdown,text/markdown"
          className="sr-only"
          disabled={isImporting}
          onChange={(event) => {
            void handleFileChange(event.target.files?.[0]);
          }}
        />
        <Button
          variant="secondary"
          size="md"
          disabled={isImporting || !hasSession}
          onClick={() => fileInputRef.current?.click()}
        >
          {t('reader.import.chooseFile')}
        </Button>
        {!hasSession && (
          <p role="status" className="text-sm text-accent-warning">
            {t('reader.import.sessionRequired')}
          </p>
        )}
        {fileName && (
          <p className="text-sm text-foreground-muted">
            {t('reader.import.selected', { name: fileName })}
          </p>
        )}
      </div>

      {readFailed && (
        <p role="alert" className="text-sm text-accent-error">
          {t('reader.import.readError')}
        </p>
      )}
      {failureReason && !readFailed && (
        <p role="alert" className="text-sm text-accent-error">
          {t(FAILURE_MESSAGE_KEY[failureReason])}
        </p>
      )}

      {okPreview && !failureReason && (
        <div className="rounded-md border border-border p-3 flex flex-col gap-2 text-sm">
          <p className="font-medium text-foreground">
            {t('reader.import.sourceBook', { title: okPreview.sourceBookTitle })}
          </p>
          <p
            role="status"
            className={
              mismatch
                ? 'text-accent-error'
                : needsMapping
                  ? 'text-accent-warning'
                  : 'text-foreground-muted'
            }
          >
            {mismatch
              ? t('reader.import.bookMismatch')
              : needsMapping
                ? t('reader.import.bookUnknown')
                : t('reader.import.bookMatch')}
          </p>
          <p className="text-foreground-muted">
            {t('reader.import.countsTotal', { count: okPreview.counts.total })}
          </p>
          <p className="text-foreground-muted">
            {t('reader.import.countsByType', {
              highlights: okPreview.counts.highlights,
              bookmarks: okPreview.counts.bookmarks,
              comments: okPreview.counts.comments,
            })}
          </p>
          <ul className="list-disc ps-5 text-foreground-muted flex flex-col gap-1">
            {countsOf(okPreview).map((entry) => (
              <li key={entry.key}>{t(entry.key, entry.params)}</li>
            ))}
          </ul>
          {needsMapping && (
            <label className="flex items-center gap-2 text-foreground">
              <input
                type="checkbox"
                checked={mappingConfirmed}
                onChange={(event) => setMappingConfirmed(event.target.checked)}
                disabled={isImporting}
                className="accent-accent"
              />
              {t('reader.import.explicitMapping')}
            </label>
          )}
        </div>
      )}

      {okPreview && okPreview.applicable.length === 0 && !mismatch && (
        <p role="status" className="text-sm text-foreground-muted">
          {t('reader.import.nothingToImport')}
        </p>
      )}

      {confirmResult?.interrupted && (
        <p role="alert" className="text-sm text-accent-error">
          {t('reader.import.interrupted', { applied: confirmResult.applied })}
        </p>
      )}
      {confirmResult &&
        !confirmResult.stale &&
        !confirmResult.interrupted &&
        confirmResult.failures.length > 0 && (
          <div role="alert" className="text-sm text-accent-error flex flex-col gap-1">
            <p>{t('reader.import.partial', { applied: confirmResult.applied, total })}</p>
            <ul className="list-disc ps-5">
              {confirmResult.failures.map((f) => (
                <li key={f.id}>{f.type}</li>
              ))}
            </ul>
          </div>
        )}
      {confirmResult?.stale && (
        <p role="alert" className="text-sm text-accent-error">
          {t('reader.import.stale')}
        </p>
      )}

      {isImporting && (
        <p role="status" aria-live="polite" className="text-sm text-foreground-muted">
          {t('reader.import.importing')}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          size="md"
          disabled={!confirmAllowed || isImporting}
          onClick={() => void handleConfirm()}
        >
          {t('reader.import.confirm', { count: okPreview?.applicable.length ?? 0 })}
        </Button>
      </div>
    </div>
  );
}
