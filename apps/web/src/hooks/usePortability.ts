import { useCallback, useRef, useState } from 'react';
import { useAuthStore, useReaderStore } from '../stores';
import { usePreferencesStore } from '../stores/preferences';
import { syncAll, getPendingSyncCount } from '../lib/offline/sync-engine';
import {
  exportPortabilityArchive,
  fetchBookState,
  fetchLibraryBooks,
  parsePortabilityFile,
  type BookStateData,
} from '../lib/portability/service';
import { analyzeImport, planImport, type PortabilityPreview } from '../lib/portability/import';
import { applyImportPlan } from '../lib/portability/apply';
import { applyPortabilityPreferences } from '../lib/portability/preferences';
import type { ReadinessBookState } from '../lib/portability/import';
import { useTranslation } from './useTranslation';

export interface PortabilityDialogState {
  isOpen: boolean;
  scope: 'book' | 'account';
  bookId: string | null;
  bookTitle: string | null;
  bookSlug: string | null;
  preview: PortabilityPreview | null;
  isAnalyzing: boolean;
  isApplying: boolean;
  error: string | null;
  includeBookFiles: boolean;
  lastResult: string | null;
  /** Explicit agreement to enable on-device AI when the archive requests it. */
  aiImportConfirmed: boolean;
}

const initialState: PortabilityDialogState = {
  isOpen: false,
  scope: 'book',
  bookId: null,
  bookTitle: null,
  bookSlug: null,
  preview: null,
  isAnalyzing: false,
  isApplying: false,
  error: null,
  includeBookFiles: false,
  lastResult: null,
  aiImportConfirmed: false,
};

function downloadBlob(bytes: Uint8Array, filename: string, mimeType: string) {
  const view = new Uint8Array(bytes.byteLength);
  view.set(bytes);
  const blob = new Blob([view.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function usePortability() {
  const { t } = useTranslation();
  const token = useAuthStore((state) => state.sessionToken);
  const [state, setState] = useState<PortabilityDialogState>(initialState);
  const controllerRef = useRef<AbortController | null>(null);

  const open = useCallback(
    (scope: 'book' | 'account', book?: { id: string; title: string | null; slug: string }) => {
      controllerRef.current?.abort();
      setState(() => ({
        ...initialState,
        isOpen: true,
        scope,
        bookId: book?.id ?? null,
        bookTitle: book?.title ?? null,
        bookSlug: book?.slug ?? null,
        // Bundling EPUB files is an explicit opt-in shown only for account
        // scope; it must never default on (book scopes have no toggle).
        includeBookFiles: false,
      }));
    },
    [],
  );

  const close = useCallback(() => {
    controllerRef.current?.abort();
    setState((prev) => ({ ...prev, isOpen: false, preview: null, error: null, lastResult: null }));
  }, []);

  const setIncludeBookFiles = useCallback((includeBookFiles: boolean) => {
    setState((prev) => ({ ...prev, includeBookFiles }));
  }, []);

  const setAiImportConfirmed = useCallback((aiImportConfirmed: boolean) => {
    setState((prev) => ({ ...prev, aiImportConfirmed }));
  }, []);

  const exportArchive = useCallback(async () => {
    if (!token) {
      setState((prev) => ({ ...prev, error: t('portability.signInRequired') }));
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setState((prev) => ({ ...prev, error: null, lastResult: null }));
    try {
      // Issue #1688: reconcile the offline queue before export so pending
      // annotations/progress are flushed to the server and included in the
      // archive. A failed flush preserves the local queue.
      await syncAll();
      const pendingCount = await getPendingSyncCount();
      if (pendingCount > 0) {
        setState((prev) => ({
          ...prev,
          error: t('portability.exportPendingSync', { count: pendingCount }),
        }));
        return;
      }

      const books = await fetchLibraryBooks(token, controller.signal);
      const scope = state.scope;
      const targets = scope === 'account' ? books : books.filter((b) => b.id === state.bookId);
      if (targets.length === 0 && scope === 'book') {
        setState((prev) => ({ ...prev, error: t('portability.bookNotFound') }));
        return;
      }
      const states: Record<string, BookStateData> = {};
      for (const book of targets) {
        states[book.id] = await fetchBookState(book.id, token, controller.signal);
      }
      const readerPrefs = usePreferencesStore.getState().reader;
      const preferences =
        scope === 'account'
          ? {
              theme: readerPrefs.theme,
              fontFamily: readerPrefs.fontFamily,
              fontSize: readerPrefs.fontSize,
              lineHeight: readerPrefs.lineHeight as 1 | 2 | 3,
              pageWidth: readerPrefs.pageWidth,
              direction: readerPrefs.direction,
              writingMode: readerPrefs.writingMode,
              aiEnabled: readerPrefs.aiEnabled,
            }
          : undefined;
      const archive = await exportPortabilityArchive({
        token,
        scope,
        books: targets,
        states,
        preferences,
        includeBookFiles: state.includeBookFiles,
        signal: controller.signal,
      });
      downloadBlob(archive.bytes, archive.filename, archive.mimeType);
      if (!archive.isComplete) {
        const failedCount = archive.completeness.filter((e) => e.status === 'failed').length;
        setState((prev) => ({
          ...prev,
          lastResult: t('portability.exportPartial', { count: failedCount }),
        }));
        return;
      }
      setState((prev) => ({ ...prev, lastResult: t('portability.exportDone') }));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setState((prev) => ({ ...prev, error: t('portability.exportFailed') }));
    }
  }, [token, state.scope, state.bookId, state.includeBookFiles, t]);

  const importFile = useCallback(
    async (file: File) => {
      if (!token) {
        setState((prev) => ({ ...prev, error: t('portability.signInRequired') }));
        return;
      }
      const controller = new AbortController();
      controllerRef.current = controller;
      setState((prev) => ({
        ...prev,
        isAnalyzing: true,
        error: null,
        preview: null,
        aiImportConfirmed: false,
      }));
      try {
        const { json } = await parsePortabilityFile(file);

        // Determine "current" state to diff against. Book scope uses the
        // reader store (fresh, offline-aware). Account scope fetches the
        // library and each book's state.
        // library and each book's state.
        const currentByBook: Record<string, ReadinessBookState | null> = {};
        if (state.scope === 'book' && state.bookId) {
          const reader = useReaderStore.getState();
          currentByBook[state.bookId] = {
            highlights: reader.highlights,
            comments: reader.comments,
            bookmarks: reader.bookmarks,
            progress: {
              ...reader.progress,
              revision: reader.progress.revision ?? 0,
            },
          };
        } else {
          const books = await fetchLibraryBooks(token, controller.signal);
          for (const book of books) {
            const data = await fetchBookState(book.id, token, controller.signal);
            currentByBook[book.id] = {
              highlights: data.highlights,
              comments: data.comments,
              bookmarks: data.bookmarks,
              progress: {
                ...data.progress,
                revision: data.progress.revision ?? 0,
              },
            };
          }
        }

        const preview = analyzeImport(json, currentByBook);
        // Account imports may contain books the current library lacks; they
        // are shown as skipped and are not applied.
        setState((prev) => ({ ...prev, preview, isAnalyzing: false }));
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setState((prev) => ({
          ...prev,
          isAnalyzing: false,
          error: err instanceof Error ? err.message : t('portability.importInvalid'),
        }));
      }
    },
    [token, state.scope, state.bookId, t],
  );

  const confirmImport = useCallback(async () => {
    if (!token || !state.preview) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setState((prev) => ({ ...prev, isApplying: true, error: null }));
    try {
      const plan = await planImport(state.preview);
      const result = await applyImportPlan({
        token,
        preview: state.preview,
        plan,
        signal: controller.signal,
      });

      // Restore account-level preferences (user metadata) when present.
      if (state.scope === 'account') {
        const prefsItem = state.preview.envelope.items.find((i) => i.type === 'preferences');
        if (prefsItem && prefsItem.type === 'preferences') {
          const prefs = usePreferencesStore.getState();
          applyPortabilityPreferences(
            prefsItem.preferences,
            {
              setTheme: prefs.setTheme,
              setFontFamily: prefs.setFontFamily,
              setFontSize: prefs.setFontSize,
              setLineHeight: prefs.setLineHeight,
              setPageWidth: prefs.setPageWidth,
              setDirection: prefs.setDirection,
              setWritingMode: prefs.setWritingMode,
              setAiEnabled: prefs.setAiEnabled,
            },
            {
              currentAiEnabled: prefs.reader.aiEnabled,
              aiImportConfirmed: state.aiImportConfirmed,
            },
          );
        }
      }

      setState((prev) => ({
        ...prev,
        isApplying: false,
        preview: null,
        lastResult: t('portability.importDone', {
          applied: result.applied,
          progress: result.progressApplied,
        }),
      }));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setState((prev) => ({ ...prev, isApplying: false, error: t('portability.applyFailed') }));
    }
  }, [token, state.preview, state.scope, state.aiImportConfirmed, t]);

  return {
    state,
    open,
    close,
    setIncludeBookFiles,
    exportArchive,
    importFile,
    confirmImport,
    setAiImportConfirmed,
  };
}
