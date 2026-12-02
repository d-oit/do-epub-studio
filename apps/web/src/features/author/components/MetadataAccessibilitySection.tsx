import type { AuthorAccessibilityMetadata } from '@do-epub-studio/shared';
import {
  ACCESSIBILITY_FEATURE_VOCABULARY,
  ACCESSIBILITY_HAZARD_VOCABULARY,
  ACCESS_MODE_VOCABULARY,
} from '@do-epub-studio/shared';
import { useTranslation } from '../../../hooks/useTranslation';

interface MetadataAccessibilitySectionProps {
  accessibility: AuthorAccessibilityMetadata | undefined;
  onChange: (accessibility: AuthorAccessibilityMetadata) => void;
}

const fieldClassName =
  'min-h-11 w-full rounded-sm border border-border bg-background px-3 py-2 text-base text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

function toggleValue<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
}

export function MetadataAccessibilitySection({
  accessibility,
  onChange,
}: MetadataAccessibilitySectionProps) {
  const { t } = useTranslation();
  const current = accessibility ?? {
    accessModes: [],
    sufficientAccessModes: [],
    features: [],
    hazards: [],
  };
  const conformance = current.conformance;

  return (
    <fieldset className="rounded border border-border p-3">
      <legend className="px-1 text-sm font-semibold text-foreground">
        {t('author.metadata.accessibility.section')}
      </legend>
      <p className="mb-3 text-sm text-foreground-muted">
        {t('author.metadata.accessibility.hint')}
      </p>

      <div className="space-y-3">
        <div>
          <span className="mb-1 block text-sm font-medium">
            {t('author.metadata.accessibility.accessModes')}
          </span>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {ACCESS_MODE_VOCABULARY.map((mode) => (
              <label key={mode} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={current.accessModes.includes(mode)}
                  onChange={() =>
                    onChange({
                      ...current,
                      accessModes: toggleValue(current.accessModes, mode),
                    })
                  }
                  className="h-4 w-4"
                />
                <code className="text-xs">{mode}</code>
              </label>
            ))}
          </div>
        </div>

        <div>
          <span className="mb-1 block text-sm font-medium">
            {t('author.metadata.accessibility.hazards')}
          </span>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {ACCESSIBILITY_HAZARD_VOCABULARY.map((hazard) => (
              <label key={hazard} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={current.hazards.includes(hazard)}
                  onChange={() =>
                    onChange({ ...current, hazards: toggleValue(current.hazards, hazard) })
                  }
                  className="h-4 w-4"
                />
                <code className="text-xs">{hazard}</code>
              </label>
            ))}
          </div>
        </div>

        <div>
          <span className="mb-1 block text-sm font-medium">
            {t('author.metadata.accessibility.features')}
          </span>
          <div
            className="grid max-h-40 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto pe-1"
            tabIndex={0}
            role="group"
            aria-label={t('author.metadata.accessibility.features')}
          >
            {ACCESSIBILITY_FEATURE_VOCABULARY.map((feature) => (
              <label key={feature} className="flex min-h-9 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={current.features.includes(feature)}
                  onChange={() =>
                    onChange({ ...current, features: toggleValue(current.features, feature) })
                  }
                  className="h-4 w-4"
                />
                <code className="text-xs">{feature}</code>
              </label>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="metadata-a11y-summary" className="mb-1 block text-sm font-medium">
            {t('author.metadata.accessibility.summary')}
          </label>
          <textarea
            id="metadata-a11y-summary"
            rows={2}
            value={current.summary ?? ''}
            onChange={(event) =>
              onChange({
                ...current,
                summary: event.target.value.trim() ? event.target.value : undefined,
              })
            }
            className={fieldClassName}
            maxLength={2_000}
          />
        </div>

        <details>
          <summary className="min-h-11 cursor-pointer text-sm font-medium">
            {t('author.metadata.accessibility.conformance')}
          </summary>
          <p className="mt-1 text-sm text-foreground-muted">
            {t('author.metadata.accessibility.conformanceHint')}
          </p>
          <div className="mt-2 space-y-3">
            <div>
              <label htmlFor="metadata-a11y-claim" className="mb-1 block text-sm font-medium">
                {t('author.metadata.accessibility.claim')}
              </label>
              <input
                id="metadata-a11y-claim"
                type="text"
                value={current.conformance?.claim ?? ''}
                onChange={(event) =>
                  onChange({
                    ...current,
                    conformance: event.target.value.trim()
                      ? {
                          claim: event.target.value,
                          certifiedBy: current.conformance?.certifiedBy ?? '',
                          certifierCredential: current.conformance?.certifierCredential,
                          certifierReport: current.conformance?.certifierReport,
                          evidence: current.conformance?.evidence ?? '',
                        }
                      : undefined,
                  })
                }
                className={fieldClassName}
                maxLength={200}
                placeholder={t('author.metadata.accessibility.claimPlaceholder')}
              />
            </div>
            {conformance && (
              <>
                <div>
                  <label
                    htmlFor="metadata-a11y-certified-by"
                    className="mb-1 block text-sm font-medium"
                  >
                    {t('author.metadata.accessibility.certifiedBy')}
                  </label>
                  <input
                    id="metadata-a11y-certified-by"
                    type="text"
                    value={conformance.certifiedBy}
                    onChange={(event) =>
                      onChange({
                        ...current,
                        conformance: { ...conformance, certifiedBy: event.target.value },
                      })
                    }
                    className={fieldClassName}
                    maxLength={255}
                  />
                </div>
                <div>
                  <label
                    htmlFor="metadata-a11y-evidence"
                    className="mb-1 block text-sm font-medium"
                  >
                    {t('author.metadata.accessibility.evidence')}
                  </label>
                  <textarea
                    id="metadata-a11y-evidence"
                    rows={2}
                    value={conformance.evidence}
                    onChange={(event) =>
                      onChange({
                        ...current,
                        conformance: { ...conformance, evidence: event.target.value },
                      })
                    }
                    aria-describedby="metadata-a11y-evidence-hint"
                    className={fieldClassName}
                    maxLength={2_000}
                  />
                  <p
                    id="metadata-a11y-evidence-hint"
                    className="mt-1 text-sm text-foreground-muted"
                  >
                    {t('author.metadata.accessibility.evidenceHint')}
                  </p>
                </div>
              </>
            )}
          </div>
        </details>
      </div>
    </fieldset>
  );
}
