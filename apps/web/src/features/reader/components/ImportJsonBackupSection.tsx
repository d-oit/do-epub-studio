import { useRef, useState } from 'react';
import { ANNOTATION_INTERCHANGE_MAX_BYTES } from '@do-epub-studio/schema';
import { Button } from '../../../components/ui';
import { useTranslation } from '../../../hooks/useTranslation';
import type { TranslationKeys } from '../../../i18n';
import { useAuthStore } from '../../../stores/auth';
import { useReaderStore } from '../../../stores/reader';
import { InterchangeError, useAnnotationInterchange } from '../hooks/useAnnotationInterchange';

interface ImportJsonBackupSectionProps {
  /** Called after a fully successful import so the panel can close. */
  onImported: () => void;
}

/**
 * Draft JSON backup import (F6): the annotation-interchange draft moved off the
 * permanent reader bar into the Export/Import panel. The file is read locally,
 * then merged through the profile-storage endpoint, so importing needs a
 * session and an internet connection. Failures surface inline; a parse or
 * validation failure never writes anything.
 */
export function ImportJsonBackupSection({ onImported }: ImportJsonBackupSectionProps) {
  const { t } = useTranslation();
  const bookId = useAuthStore((state) => state.bookId);
  const bookTitle = useAuthStore((state) => state.bookTitle);
  const hasSession = useAuthStore((state) => Boolean(state.bookId && state.sessionToken));
  const isOffline = useReaderStore((state) => state.isOffline);
  const { importDraft } = useAnnotationInterchange(bookId, bookTitle);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKeys | null>(null);

  const blocked = !hasSession || isOffline;

  async function handleFileChange(file: File | undefined): Promise<void> {
    setErrorKey(null);
    setFileName(file?.name ?? null);
    if (!file) return;
    if (file.size > ANNOTATION_INTERCHANGE_MAX_BYTES) {
      setErrorKey('reader.import.tooLarge');
      return;
    }
    setIsImporting(true);
    try {
      await importDraft(file);
      onImported();
    } catch (error) {
      setErrorKey(
        error instanceof InterchangeError && error.code === 'invalid_format'
          ? 'reader.import.jsonInvalidFormat'
          : 'reader.import.jsonError',
      );
    } finally {
      setIsImporting(false);
    }
  }

  return (
    <div
      className="flex flex-col gap-4 border-t border-border pt-4"
      data-container-name="reader-import-json-backup"
    >
      <p className="text-sm text-foreground-muted">{t('reader.import.jsonDescription')}</p>

      <div className="flex flex-col gap-2">
        <input
          ref={fileInputRef}
          id="reader-import-json-file"
          type="file"
          accept=".json,application/json"
          className="sr-only"
          disabled={isImporting || blocked}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Reset so picking the same file again re-triggers onChange.
            event.target.value = '';
            void handleFileChange(file);
          }}
        />
        <Button
          variant="secondary"
          size="md"
          disabled={isImporting || blocked}
          onClick={() => fileInputRef.current?.click()}
        >
          {t('reader.import.jsonChooseFile')}
        </Button>
        {isOffline && (
          <p role="status" className="text-sm text-accent-warning">
            {t('reader.import.jsonOnlineRequired')}
          </p>
        )}
        {!isOffline && !hasSession && (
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

      {errorKey && (
        <p role="alert" className="text-sm text-accent-error">
          {t(errorKey)}
        </p>
      )}
      {isImporting && (
        <p role="status" aria-live="polite" className="text-sm text-foreground-muted">
          {t('reader.import.importing')}
        </p>
      )}
    </div>
  );
}
