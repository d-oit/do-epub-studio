import { Link } from 'react-router-dom';
import { useTranslation } from '../../hooks/useTranslation';
import { LoginHeader } from '../../components/LoginHeader';
import { APP_NAME } from '../../config/app-identity';

/**
 * Contact address for privacy and imprint questions. A deployment operator
 * sets `VITE_LEGAL_CONTACT_EMAIL`; the placeholder makes a missing
 * configuration visible instead of silently shipping no contact.
 */
export const OPERATOR_CONTACT_EMAIL =
  import.meta.env.VITE_LEGAL_CONTACT_EMAIL ?? 'privacy@example.com';

/**
 * Legal notices: privacy notice, imprint, and terms.
 *
 * Plain-language disclosure for a self-hostable reader, not legal advice; a
 * deployment operator is expected to adapt the text and the contact address
 * to their own legal entity. Static and public: reachable from the login page
 * and the settings page, both linked below and from those surfaces.
 */
export function LegalPage() {
  const { t } = useTranslation();

  return (
    <div className="flex min-h-dvh flex-col overflow-x-clip bg-background px-4 py-6 sm:px-6 lg:px-8">
      <LoginHeader />

      <main id="main-content" className="mx-auto w-full max-w-2xl pt-6 pb-8">
        <h1 className="text-balance font-display text-3xl font-bold leading-tight text-foreground sm:text-4xl">
          {t('legal.title')}
        </h1>

        <div className="mt-8 space-y-6">
          <section
            aria-labelledby="legal-privacy"
            className="rounded-lg border border-border bg-background-secondary p-5 shadow-md sm:p-7"
          >
            <h2 id="legal-privacy" className="text-lg font-semibold text-foreground">
              {t('legal.privacy.title')}
            </h2>
            <p className="mt-2 text-sm text-foreground-muted">{t('legal.privacy.intro')}</p>
            <ul className="mt-3 list-disc space-y-2 ps-5 text-sm text-foreground">
              <li>{t('legal.privacy.account')}</li>
              <li>{t('legal.privacy.reading')}</li>
              <li>{t('legal.privacy.device')}</li>
              <li>{t('legal.privacy.telemetry')}</li>
              <li>{t('legal.privacy.noSale')}</li>
            </ul>
            <p className="mt-3 text-sm text-foreground-muted">{t('legal.privacy.rights')}</p>
            <p className="mt-2 text-sm text-foreground">
              <a
                href={`mailto:${OPERATOR_CONTACT_EMAIL}`}
                className="text-accent underline underline-offset-2"
              >
                {OPERATOR_CONTACT_EMAIL}
              </a>
            </p>
          </section>

          <section
            aria-labelledby="legal-imprint"
            className="rounded-lg border border-border bg-background-secondary p-5 shadow-md sm:p-7"
          >
            <h2 id="legal-imprint" className="text-lg font-semibold text-foreground">
              {t('legal.imprint.title')}
            </h2>
            <p className="mt-2 text-sm text-foreground">{APP_NAME}</p>
            <p className="mt-1 text-sm text-foreground-muted">{t('legal.imprint.operator')}</p>
            <p className="mt-1 text-sm text-foreground">
              <a
                href={`mailto:${OPERATOR_CONTACT_EMAIL}`}
                className="text-accent underline underline-offset-2"
              >
                {OPERATOR_CONTACT_EMAIL}
              </a>
            </p>
          </section>

          <section
            aria-labelledby="legal-terms"
            className="rounded-lg border border-border bg-background-secondary p-5 shadow-md sm:p-7"
          >
            <h2 id="legal-terms" className="text-lg font-semibold text-foreground">
              {t('legal.terms.title')}
            </h2>
            <p className="mt-2 text-sm text-foreground-muted">{t('legal.terms.body')}</p>
          </section>

          <div>
            {/* eslint-disable-next-line i18next/no-literal-string -- route path */}
            <Link to="/login" className="text-sm text-accent underline underline-offset-2">
              {t('legal.backToLogin')}
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
