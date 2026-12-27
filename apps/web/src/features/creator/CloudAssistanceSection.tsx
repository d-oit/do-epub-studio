import { Modal } from '@do-epub-studio/ui';
import type { EditorialCategory } from '@do-epub-studio/reader-core';
import { useTranslation } from '../../hooks/useTranslation';
import type { TranslationKeys } from '../../i18n/en';
import type { CloudDispatchResult } from '../../lib/api/creator';

const CATEGORY_LABELS: Record<EditorialCategory, TranslationKeys> = {
  spelling: 'asst.catSpelling',
  grammar: 'asst.catGrammar',
  story: 'asst.catStory',
  logic: 'asst.catLogic',
};

interface CloudAssistanceSectionProps {
  consent: { allowed: boolean; cloudQualified: boolean } | null;
  saving: boolean;
  cloudDispatching: boolean;
  cloudResult: CloudDispatchResult | null;
  consentModalOpen: boolean;
  cloudConfirmOpen: boolean;
  selectedChapters: Array<{ ref: string; title: string }>;
  cloudNotes: string;
  showCloudNotes: boolean;
  onToggleConsent: () => void;
  onOpenCloudConfirm: () => void;
  onCloseConsentModal: () => void;
  onConfirmCloudConsent: () => void;
  onCloseCloudConfirm: () => void;
  onConfirmCloudDispatch: () => void;
}

export function CloudAssistanceSection({
  consent,
  saving,
  cloudDispatching,
  cloudResult,
  consentModalOpen,
  cloudConfirmOpen,
  selectedChapters,
  cloudNotes,
  showCloudNotes,
  onToggleConsent,
  onOpenCloudConfirm,
  onCloseConsentModal,
  onConfirmCloudConsent,
  onCloseCloudConfirm,
  onConfirmCloudDispatch,
}: CloudAssistanceSectionProps): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <>
      <div className="mt-4 border-t border-border pt-3">
        <h3 className="text-sm font-medium">{t('asst.cloudTitle')}</h3>
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={consent?.allowed ?? false}
            disabled={saving || !consent}
            onChange={onToggleConsent}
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
            disabled={cloudDispatching || selectedChapters.length === 0}
            onClick={onOpenCloudConfirm}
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
                    <p className="font-medium">
                      {t(CATEGORY_LABELS[finding.category as EditorialCategory] ?? 'asst.catStory')}
                    </p>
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
        {showCloudNotes && <p className="mt-1 text-xs text-foreground-muted">{cloudNotes}</p>}
      </div>

      <Modal
        isOpen={consentModalOpen}
        onClose={onCloseConsentModal}
        title={t('asst.cloudConsentModalTitle')}
      >
        <p className="text-sm text-foreground-muted">{t('asst.cloudConsentModalBody')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCloseConsentModal}
            className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary"
          >
            {t('asst.cloudConsentModalCancel')}
          </button>
          <button
            type="button"
            onClick={onConfirmCloudConsent}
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
        onClose={onCloseCloudConfirm}
        title={t('asst.cloudDispatchConfirmTitle')}
      >
        <p className="text-sm text-foreground-muted">{t('asst.cloudDispatchConfirmBody')}</p>
        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-sm">
          {selectedChapters.map((ch) => (
            <li key={ch.ref} className="text-foreground-muted">
              {ch.title}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-foreground-muted">{t('asst.cloudDispatchConfirmNote')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCloseCloudConfirm}
            className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-background-secondary"
          >
            {t('asst.cloudConsentModalCancel')}
          </button>
          <button
            type="button"
            onClick={onConfirmCloudDispatch}
            className="rounded-lg bg-accent px-3 py-1.5 text-sm text-white"
          >
            {t('asst.cloudDispatchConfirmSend')}
          </button>
        </div>
      </Modal>
    </>
  );
}
