import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '@do-epub-studio/ui';
import { useTranslation } from '../../hooks/useTranslation';
import type { TranslationKeys } from '../../i18n/en';
import { useAuthStore } from '../../stores/auth';
import {
  createTransformersEditorialPlugin,
  EDITORIAL_PLUGIN_CATEGORIES,
  effectiveCategoryAvailability,
  LANGUAGE_TOOL_EDITORIAL_CATEGORIES,
  milestone,
  QUALIFICATION_MILESTONES,
  TRANSFORMERS_EDITORIAL_CATEGORIES,
  type EditorialCategory,
  type ModelLoadProgress,
  type ModelLoadState,
} from '@do-epub-studio/reader-core';
import {
  fetchAssistanceConsent,
  setAssistanceConsent,
  dispatchCloudAssistance,
  type CloudDispatchResult,
} from '../../lib/api/creator';
import { useEditorialReview } from './hooks/useEditorialReview';
import type { EditorialEngine } from './lib/editorial-dispatch';

const CATEGORY_LABELS: Record<EditorialCategory, TranslationKeys> = {
  spelling: 'asst.catSpelling',
  grammar: 'asst.catGrammar',
  story: 'asst.catStory',
  logic: 'asst.catLogic',
};

/**
 * Adapters are probed per category (GOAP-273): the quantized Transformers.js
 * engine answers story/logic once it has been explicitly prepared below; the
 * LanguageTool adapter (A2) is registered by useEditorialReview only when
 * VITE_LANGUAGETOOL_URL is configured (ADR-274: deployment-local service).
 * The engine-less local plugin is no longer dispatched — a category without a
 * present engine reports `engine_missing` instead of pretending a run
 * happened. Presence is always read from the capability, never inferred.
 */
const transformersPlugin = createTransformersEditorialPlugin();

interface AssistancePanelProps {
  bookId: string;
}

/**
 * Wave 4 (GOAP-999, AI-01/AI-02): editorial assistance surface.
 *
 * Every state shown here is derived, never assumed: a category reads its
 * availability from the qualification gate, and a review run reports whatever
 * the engine seam actually returns. With no engine bundled that is
 * `unavailable/engine_missing` — the panel says so instead of implying the
 * check ran and found nothing.
 */
export function AssistancePanel({ bookId }: AssistancePanelProps): React.JSX.Element {
  const { t } = useTranslation();
  const sessionToken = useAuthStore((s) => s.sessionToken);
  const token = sessionToken ?? '';

  const review = useEditorialReview(bookId, token);
  const [consent, setConsent] = useState<{ allowed: boolean; cloudQualified: boolean } | null>(
    null,
  );
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [engineLoad, setEngineLoad] = useState<ModelLoadState | null>(null);
  const [engineProgress, setEngineProgress] = useState<ModelLoadProgress | null>(null);
  const [preparing, setPreparing] = useState(false);
  // Issue #1702: per-send cloud dispatch confirmation and result.
  const [cloudConfirmOpen, setCloudConfirmOpen] = useState(false);
  const [cloudDispatching, setCloudDispatching] = useState(false);
  const [cloudResult, setCloudResult] = useState<CloudDispatchResult | null>(null);

  const engines = useMemo<EditorialEngine[]>(() => {
    const list: EditorialEngine[] = [
      { categories: TRANSFORMERS_EDITORIAL_CATEGORIES, plugin: transformersPlugin },
    ];
    if (review.languageToolPlugin) {
      list.push({
        categories: LANGUAGE_TOOL_EDITORIAL_CATEGORIES,
        plugin: review.languageToolPlugin,
      });
    }
    return list;
  }, [review.languageToolPlugin]);

  const enginePresent = (category: EditorialCategory): boolean => {
    if (TRANSFORMERS_EDITORIAL_CATEGORIES.includes(category)) {
      return transformersPlugin.capabilities.editorial?.hasEngine() ?? false;
    }
    return review.languageToolAvailable;
  };

  // Stable identity: the plugin's progress-listener Set dedupes by reference,
  // so a re-render must not register a second listener.
  const onEngineProgress = useCallback((progress: ModelLoadProgress) => {
    setEngineProgress(progress);
  }, []);

  /**
   * Labelled download: the ~500 MB model fetch happens only here, behind a
   * visible button with progress — never implicitly inside a review run
   * (the B1 load contract).
   */
  const prepareEngine = async () => {
    setPreparing(true);
    setError(null);
    try {
      setEngineLoad(await transformersPlugin.capabilities.editorial.load(onEngineProgress));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreparing(false);
    }
  };

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setConsent(await fetchAssistanceConsent(bookId, token));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [bookId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  const runCheck = (): void => {
    void review.run(engines, EDITORIAL_PLUGIN_CATEGORIES);
  };

  /**
   * Enabling cloud assistance always routes through the confirmation modal
   * (issue #1546): the checkbox alone never sends consent, so nothing can be
   * recorded — let alone dispatched — without the explicit modal acknowledgment.
   * Revoking consent is a direct, single action.
   */
  const toggleConsent = async () => {
    if (!consent || !token || saving) return;
    if (!consent.allowed) {
      setConsentModalOpen(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      setConsent(await setAssistanceConsent(bookId, false, token));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const confirmCloudConsent = async () => {
    if (!token || saving) return;
    setConsentModalOpen(false);
    setSaving(true);
    setError(null);
    try {
      setConsent(await setAssistanceConsent(bookId, true, token));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const cloud = milestone('cloud-provider');

  /**
   * Issue #1702: the "Invoke cloud" button opens a per-send confirmation
   * modal. Only an explicit confirmation extracts the selected chapter text
   * and dispatches it to the qualified cloud provider. Cancelling, changing
   * the selection, or signing out before confirming prevents the send.
   */
  const openCloudConfirm = () => {
    if (!consent?.allowed || !consent?.cloudQualified) return;
    if (review.selected.length === 0) return;
    setCloudResult(null);
    setCloudConfirmOpen(true);
  };

  const confirmCloudDispatch = async () => {
    if (!token || cloudDispatching) return;
    setCloudConfirmOpen(false);
    setCloudDispatching(true);
    setError(null);
    try {
      const passages = await review.getSelectedPassages();
      if (passages.length === 0) {
        setError(t('asst.textRequired'));
        return;
      }
      const result = await dispatchCloudAssistance(bookId, passages, token);
      setCloudResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCloudDispatching(false);
    }
  };

  return (
    <section aria-label={t('asst.title')} className="mt-6 rounded-lg border border-border p-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-foreground-muted">
        {t('asst.title')}
      </h2>

      {error && (
        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <ul className="mt-3 space-y-1">
        {EDITORIAL_PLUGIN_CATEGORIES.map((category) => {
          const availability = effectiveCategoryAvailability(category, {
            enginePresent: enginePresent(category),
          });
          return (
            <li key={category} className="flex items-center justify-between gap-2 text-sm">
              <span>{t(CATEGORY_LABELS[category])}</span>
              <span className="rounded-full bg-background-tertiary px-2 py-0.5 text-xs text-foreground-muted">
                {availability === 'available' ? t('asst.runLabel') : t('asst.engineMissing')}
              </span>
            </li>
          );
        })}
      </ul>

      {/* Grounded input: the manuscript text is loaded on demand through the
          creator's own read access (ADR-999 D1); nothing is extracted or
          hashed before this explicit action. */}
      <div className="mt-3 flex flex-col gap-2 rounded-lg border border-border p-3">
        {review.bookState === 'idle' && (
          <button
            type="button"
            onClick={() => void review.loadBook()}
            className="self-start rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary"
          >
            {t('asst.loadChapters')}
          </button>
        )}
        {review.bookState === 'loading' && (
          <span role="status" className="text-sm">
            {t('asst.loadingBook')}
          </span>
        )}
        {review.bookState === 'no_read_access' && (
          <p role="status" className="text-sm text-foreground-muted">
            {t('asst.noReadAccess')}
          </p>
        )}
        {review.bookState === 'error' && (
          <>
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {t('asst.loadFailed')}
            </p>
            <button
              type="button"
              onClick={() => void review.loadBook()}
              className="self-start rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary"
            >
              {t('asst.loadChapters')}
            </button>
          </>
        )}
        {review.bookState === 'ready' && (
          <>
            <span className="text-sm font-medium">{t('asst.chaptersLabel')}</span>
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
              {review.chapters.map((chapter) => (
                <li key={chapter.ref}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={review.selected.includes(chapter.ref)}
                      onChange={() => review.toggleChapter(chapter.ref)}
                    />
                    {/* Untrusted title: rendered as a text node, never HTML. */}
                    <span>{chapter.title}</span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {/* Story/logic engine: a labelled, user-initiated download with visible
          progress; review never triggers it (no implicit ~500 MB fetch). */}
      <div className="mt-3 flex flex-col gap-2 rounded-lg border border-border p-3">
        {engineLoad?.loaded ? (
          <span
            role="status"
            className="self-start rounded-full bg-background-tertiary px-2 py-0.5 text-xs text-foreground-muted"
          >
            {t('asst.engineReady')}
          </span>
        ) : preparing ? (
          <>
            <span className="text-sm">
              {t('asst.engineDownloading', { percent: engineProgress?.percent ?? 0 })}
            </span>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={engineProgress?.percent ?? 0}
              aria-label={t('asst.engineDownloading', { percent: engineProgress?.percent ?? 0 })}
              className="h-1.5 w-full overflow-hidden rounded-full bg-background-tertiary"
            >
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${engineProgress?.percent ?? 0}%` }}
              />
            </div>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void prepareEngine()}
            className="self-start rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary disabled:opacity-50"
          >
            {t('asst.enginePrepare')}
          </button>
        )}
        <p className="text-xs text-foreground-muted">{t('asst.engineNote')}</p>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={review.running}
          onClick={() => void runCheck()}
          className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary disabled:opacity-50"
        >
          {t('asst.runLabel')}
        </button>
        {review.textRequired && (
          <span role="status" className="text-sm text-foreground-muted">
            {t('asst.textRequired')}
          </span>
        )}
        {review.error && review.bookState !== 'error' && (
          <span role="alert" className="text-sm text-red-600 dark:text-red-400">
            {t('asst.loadFailed')}
          </span>
        )}
        {review.outcome?.status === 'unavailable' && (
          <span role="status" className="text-sm text-foreground-muted">
            {review.outcome.reason === 'engine_missing'
              ? t('asst.unavailable')
              : t('asst.engineMissing')}
          </span>
        )}
        {review.outcome?.status === 'no_supported_findings' && (
          <span role="status" className="text-sm text-foreground-muted">
            {t('asst.noFindings')}
          </span>
        )}
        {review.outcome?.status === 'ok' && (
          <ul className="w-full space-y-2">
            {review.outcome.findings.map((finding, index) => (
              <li
                key={`${finding.category}-${index}`}
                className="rounded-lg border border-border p-3 text-sm"
              >
                <div className="flex items-center gap-2 text-xs text-foreground-muted">
                  <span className="font-medium">{t(CATEGORY_LABELS[finding.category])}</span>
                  <span>
                    {finding.uncertainty === 'none'
                      ? t('asst.uncertaintyNone')
                      : finding.uncertainty === 'review_needed'
                        ? t('asst.uncertaintyReview')
                        : t('asst.uncertaintyContext')}
                  </span>
                </div>
                {/* Untrusted text: rendered as text nodes, never HTML. */}
                <p className="mt-1">{finding.explanation}</p>
                {finding.spans.map((span, spanIndex) => (
                  <blockquote
                    key={spanIndex}
                    className="mt-1 border-l-2 border-accent pl-2 text-foreground-muted"
                  >
                    {span.quote}
                  </blockquote>
                ))}
                {finding.replacement && (
                  <p className="mt-1">
                    <span className="font-medium">{t('asst.replacementLabel')}: </span>
                    {finding.replacement}
                  </p>
                )}
                {finding.referenceIds.length > 0 && (
                  <p className="mt-1 text-xs text-foreground-muted">
                    {t('asst.referencesLabel')}: {finding.referenceIds.join(', ')}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-4 border-t border-border pt-3">
        <h3 className="text-sm font-medium">{t('asst.cloudTitle')}</h3>
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={consent?.allowed ?? false}
            disabled={saving || !consent}
            onChange={() => void toggleConsent()}
          />
          <span>{t('asst.cloudConsent')}</span>
        </label>
        {consent && !consent.allowed && (
          <p className="mt-1 text-xs text-foreground-muted">{t('asst.cloudConsentOff')}</p>
        )}
        {/* Issue #1702: dispatch requires both consent AND qualification.
            The button opens a per-send confirmation, never dispatches directly. */}
        {(consent?.cloudQualified ?? false) && (consent?.allowed ?? false) ? (
          <button
            type="button"
            disabled={cloudDispatching || review.selected.length === 0}
            onClick={openCloudConfirm}
            className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-sm text-white disabled:opacity-50"
          >
            {cloudDispatching ? t('asst.dispatching') : t('asst.dispatch')}
          </button>
        ) : (
          <p role="status" className="mt-2 text-xs text-foreground-muted">
            {t('asst.cloudNotQualified')}
          </p>
        )}
        {cloudResult && (
          <div className="mt-2 w-full">
            {cloudResult.status === 'ok' && cloudResult.findings && (
              <ul className="space-y-2">
                {cloudResult.findings.map((finding, index) => (
                  <li
                    key={`cloud-${finding.category}-${index}`}
                    className="rounded-lg border border-border p-3 text-sm"
                  >
                    <p className="font-medium">{t(CATEGORY_LABELS[finding.category as EditorialCategory] ?? 'asst.catStory')}</p>
                    <p className="mt-1">{finding.explanation}</p>
                    {finding.spans.map((span, spanIndex) => (
                      <blockquote
                        key={spanIndex}
                        className="mt-1 border-l-2 border-accent pl-2 text-foreground-muted"
                      >
                        {span.quote}
                      </blockquote>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {cloudResult.status === 'no_supported_findings' && (
              <p role="status" className="text-sm text-foreground-muted">
                {t('asst.noFindings')}
              </p>
            )}
            {(cloudResult.status === 'unavailable' ||
              cloudResult.status === 'rate_limited' ||
              cloudResult.status === 'provider_error') && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {t('asst.cloudDispatchFailed')}
              </p>
            )}
          </div>
        )}
        {QUALIFICATION_MILESTONES.some((entry) => entry.status === 'met') && (
          <p className="mt-1 text-xs text-foreground-muted">{cloud.notes}</p>
        )}
      </div>

      <Modal
        isOpen={consentModalOpen}
        onClose={() => setConsentModalOpen(false)}
        title={t('asst.cloudConsentModalTitle')}
      >
        <p className="text-sm text-foreground-muted">{t('asst.cloudConsentModalBody')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConsentModalOpen(false)}
            className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary"
          >
            {t('asst.cloudConsentModalCancel')}
          </button>
          <button
            type="button"
            onClick={() => void confirmCloudConsent()}
            className="rounded-lg bg-accent px-3 py-1.5 text-sm text-white"
          >
            {t('asst.cloudConsentModalConfirm')}
          </button>
        </div>
      </Modal>

      {/* Issue #1702: per-send cloud dispatch confirmation. Shows exactly
          which chapters will leave the browser before any network request. */}
      <Modal
        isOpen={cloudConfirmOpen}
        onClose={() => setCloudConfirmOpen(false)}
        title={t('asst.cloudDispatchConfirmTitle')}
      >
        <p className="text-sm text-foreground-muted">{t('asst.cloudDispatchConfirmBody')}</p>
        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-sm">
          {review.chapters
            .filter((ch) => review.selected.includes(ch.ref))
            .map((ch) => (
              <li key={ch.ref} className="text-foreground-muted">
                {ch.title}
              </li>
            ))}
        </ul>
        <p className="mt-2 text-xs text-foreground-muted">{t('asst.cloudDispatchConfirmNote')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setCloudConfirmOpen(false)}
            className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary"
          >
            {t('asst.cloudConsentModalCancel')}
          </button>
          <button
            type="button"
            onClick={() => void confirmCloudDispatch()}
            className="rounded-lg bg-accent px-3 py-1.5 text-sm text-white"
          >
            {t('asst.cloudDispatchConfirmSend')}
          </button>
        </div>
      </Modal>
    </section>
  );
}
