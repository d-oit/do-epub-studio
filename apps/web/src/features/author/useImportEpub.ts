import { useCallback, useState } from 'react';
import type { AuthorPublication } from '@do-epub-studio/shared';
import {
  importEpubFromPublished,
  isDraftConflict,
  type ImportEpubData,
} from '../../lib/api/author';

interface UseImportEpubOptions {
  bookId: string | undefined;
  sessionToken: string | null;
  /** Flush pending autosaves before replacing the draft; false means the save failed. */
  flushDraft: () => Promise<boolean>;
  getDraftVersion: () => number;
  /** Apply the imported publication to the page's manuscript state. */
  onImported: (publication: AuthorPublication, draftVersion: number) => void;
  /** Surface the optimistic-concurrency conflict banner. */
  onConflict: () => void;
  /** Message used when flushing the pending draft fails. */
  flushErrorMessage: string;
}

/**
 * "Import from published EPUB" flow (issue #1544): confirmation modal state,
 * the POST to `/import-epub`, and conflict handling. Keeps the workspace page
 * slim; the modal UI lives in `ImportEpubModal`.
 */
export function useImportEpub({
  bookId,
  sessionToken,
  flushDraft,
  getDraftVersion,
  onImported,
  onConflict,
  flushErrorMessage,
}: UseImportEpubOptions) {
  const [isOpen, setIsOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [result, setResult] = useState<ImportEpubData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(() => {
    setError(null);
    setResult(null);
    setIsOpen(true);
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    setResult(null);
    setError(null);
  }, []);

  const run = useCallback(async () => {
    if (!bookId) return;
    setIsBusy(true);
    setError(null);
    try {
      if (!(await flushDraft())) throw new Error(flushErrorMessage);
      const imported = await importEpubFromPublished(bookId, getDraftVersion(), sessionToken);
      onImported(imported.publication, imported.draftVersion);
      setResult(imported);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (isDraftConflict(failure)) onConflict();
      setError(message);
    } finally {
      setIsBusy(false);
    }
  }, [
    bookId,
    sessionToken,
    flushDraft,
    flushErrorMessage,
    getDraftVersion,
    onImported,
    onConflict,
  ]);

  return { isOpen, isBusy, result, error, open, close, run };
}
