import type { AuthorPublication } from '@do-epub-studio/shared';
import { Button } from '../../../components/ui';
import { useTranslation } from '../../../hooks/useTranslation';
import { useImportEpub } from '../useImportEpub';
import { ImportEpubModal } from './ImportEpubModal';

interface ImportEpubActionProps {
  bookId: string | undefined;
  sessionToken: string | null;
  flushDraft: () => Promise<boolean>;
  getDraftVersion: () => number;
  onImported: (publication: AuthorPublication, draftVersion: number) => void;
  onConflict: () => void;
}

/**
 * Self-contained "Import from published EPUB" action (issue #1544): header
 * trigger button plus the confirmation/result modal. Rendered in the author
 * workspace header via the `actionButton` slot.
 */
export function ImportEpubAction({
  bookId,
  sessionToken,
  flushDraft,
  getDraftVersion,
  onImported,
  onConflict,
}: ImportEpubActionProps) {
  const { t } = useTranslation();
  const importEpub = useImportEpub({
    bookId,
    sessionToken,
    flushDraft,
    getDraftVersion,
    onImported,
    onConflict,
    flushErrorMessage: t('author.publishSaveError'),
  });

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="min-h-11"
        onClick={() => importEpub.open()}
      >
        {t('author.import.button')}
      </Button>
      <ImportEpubModal
        isOpen={importEpub.isOpen}
        onClose={importEpub.close}
        draftVersion={getDraftVersion()}
        importResult={importEpub.result}
        importError={importEpub.error}
        isImporting={importEpub.isBusy}
        onImport={() => void importEpub.run()}
      />
    </>
  );
}
