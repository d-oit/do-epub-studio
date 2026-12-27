import { availableLocales } from '../i18n';
import { useTranslation } from '../hooks/useTranslation';

export function LocaleSwitcher(): React.ReactNode {
  const { locale, setLocale, t } = useTranslation();

  return (
    <select
      aria-label={t('a11y.select_locale')}
      // h-11 = 44px: meets the repo's 44px touch-target policy (reader-ui-ux,
      // accessibility-auditor) asserted by login-responsive-controls.spec.ts.
      className="bg-background border border-border rounded-lg px-2 h-11 text-sm focus:border-accent focus:ring-2 focus:ring-accent/20 outline-none transition-all duration-150"
      value={locale}
      onChange={(event) => setLocale(event.target.value as typeof locale)}
    >
      {availableLocales().map(({ code, label }) => (
        <option key={code} value={code}>
          {label}
        </option>
      ))}
    </select>
  );
}
