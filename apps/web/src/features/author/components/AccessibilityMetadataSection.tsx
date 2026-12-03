import type {
  AccessibilityFeature,
  AccessibilityHazard,
  AccessibilityMode,
  AccessibilitySufficientMode,
  AuthorAccessibilityMetadata,
} from '@do-epub-studio/shared';
import { useTranslation } from '../../../hooks/useTranslation';
import type { TranslationKeys } from '../../../i18n';

interface AccessibilityMetadataSectionProps {
  value: AuthorAccessibilityMetadata | undefined;
  onChange: (next: AuthorAccessibilityMetadata) => void;
  fieldClassName: string;
}

const DEFAULT_ACCESSIBILITY: AuthorAccessibilityMetadata = {
  accessModes: ['textual'],
  accessModeSufficient: ['textual'],
  features: ['structuralNavigation', 'tableOfContents', 'readingOrder'],
  hazards: ['unknown'],
};

const ACCESS_MODE_OPTIONS: readonly AccessibilityMode[] = [
  'textual',
  'visual',
  'auditory',
  'tactile',
];

const MODE_LABEL_KEYS: Record<AccessibilityMode, TranslationKeys> = {
  textual: 'author.metadata.a11y.mode.textual',
  visual: 'author.metadata.a11y.mode.visual',
  auditory: 'author.metadata.a11y.mode.auditory',
  tactile: 'author.metadata.a11y.mode.tactile',
};

const SUFFICIENT_MODE_OPTIONS: readonly AccessibilitySufficientMode[] = [
  'textual',
  'textual,visual',
  'visual',
  'auditory',
];

const FEATURE_OPTIONS: readonly AccessibilityFeature[] = [
  'structuralNavigation',
  'tableOfContents',
  'readingOrder',
  'alternativeText',
  'pageNavigation',
  'displayTransformability',
  'longDescription',
];

const HAZARD_OPTIONS: readonly AccessibilityHazard[] = [
  'none',
  'noFlashingHazard',
  'noMotionSimulationHazard',
  'noSoundHazard',
  'flashing',
  'motionSimulation',
  'sound',
  'unknown',
];

export function AccessibilityMetadataSection({
  value,
  onChange,
  fieldClassName,
}: AccessibilityMetadataSectionProps) {
  const { t } = useTranslation();
  const current: AuthorAccessibilityMetadata = value ?? DEFAULT_ACCESSIBILITY;
  const selectedSufficient: AccessibilitySufficientMode =
    current.accessModeSufficient[0] ?? 'textual';
  const selectedHazard: AccessibilityHazard = current.hazards[0] ?? 'unknown';

  function toggleAccessMode(mode: AccessibilityMode) {
    const exists = current.accessModes.includes(mode);
    const next = exists
      ? current.accessModes.filter((item) => item !== mode)
      : [...current.accessModes, mode];
    if (next.length === 0) return;
    onChange({ ...current, accessModes: next });
  }

  function toggleFeature(feature: AccessibilityFeature) {
    const exists = current.features.includes(feature);
    const next = exists
      ? current.features.filter((item) => item !== feature)
      : [...current.features, feature];
    onChange({ ...current, features: next });
  }

  return (
    <fieldset className="space-y-3 rounded-sm border border-border bg-surface p-3">
      <legend className="px-1 text-sm font-semibold text-foreground">
        {t('author.metadata.a11y.heading')}
      </legend>
      <p className="text-xs text-foreground-muted">{t('author.metadata.a11y.disclaimer')}</p>

      <div>
        <span className="mb-1 block text-sm font-medium text-foreground">
          {t('author.metadata.a11y.accessModes')}
        </span>
        <div className="flex flex-wrap gap-3">
          {ACCESS_MODE_OPTIONS.map((mode) => (
            <label key={mode} className="inline-flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={current.accessModes.includes(mode)}
                onChange={() => toggleAccessMode(mode)}
              />
              <span>{t(MODE_LABEL_KEYS[mode])}</span>
            </label>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor="metadata-a11y-sufficient" className="mb-1 block text-sm font-medium">
          {t('author.metadata.a11y.accessModeSufficient')}
        </label>
        <select
          id="metadata-a11y-sufficient"
          value={selectedSufficient}
          onChange={(event) =>
            onChange({
              ...current,
              accessModeSufficient: [event.target.value as AccessibilitySufficientMode],
            })
          }
          className={fieldClassName}
        >
          {SUFFICIENT_MODE_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>

      <div>
        <span className="mb-1 block text-sm font-medium text-foreground">
          {t('author.metadata.a11y.features')}
        </span>
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {FEATURE_OPTIONS.map((feature) => (
            <label key={feature} className="inline-flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={current.features.includes(feature)}
                onChange={() => toggleFeature(feature)}
              />
              <span>{feature}</span>
            </label>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor="metadata-a11y-hazard" className="mb-1 block text-sm font-medium">
          {t('author.metadata.a11y.hazards')}
        </label>
        <select
          id="metadata-a11y-hazard"
          value={selectedHazard}
          onChange={(event) =>
            onChange({ ...current, hazards: [event.target.value as AccessibilityHazard] })
          }
          className={fieldClassName}
        >
          {HAZARD_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="metadata-a11y-summary" className="mb-1 block text-sm font-medium">
          {t('author.metadata.a11y.summary')}
        </label>
        <textarea
          id="metadata-a11y-summary"
          rows={2}
          value={current.summary ?? ''}
          onChange={(event) => onChange({ ...current, summary: event.target.value || undefined })}
          placeholder={t('author.metadata.a11y.summaryPlaceholder')}
          className={fieldClassName}
          maxLength={2_000}
        />
      </div>

      <div>
        <label htmlFor="metadata-a11y-page-source" className="mb-1 block text-sm font-medium">
          {t('author.metadata.a11y.pageBreakSource')}
        </label>
        <input
          id="metadata-a11y-page-source"
          type="text"
          value={current.pageBreakSource ?? ''}
          onChange={(event) =>
            onChange({ ...current, pageBreakSource: event.target.value || undefined })
          }
          placeholder={t('author.metadata.a11y.pageBreakSourcePlaceholder')}
          className={fieldClassName}
          maxLength={255}
        />
      </div>
    </fieldset>
  );
}
