import { useState } from 'react';
import { useTranslation } from '../../hooks/useTranslation';
import { useAuthStore } from '../../stores/auth';
import { apiRequest } from '../../lib/api';
import { closeDb, deleteLocalReadingInsights } from '../../lib/offline/db';
import { setReadingActivityConsent } from '../../lib/reading-activity-consent';

type EraseState =
  | { status: 'idle' }
  | { status: 'busy' }
  | { status: 'done'; deleted: number }
  | { status: 'failed'; message: string };

interface ReadingActivityEraseProps {
  /** Called as soon as consent is withdrawn, so the UI checkbox reflects it. */
  onConsentWithdrawn?: () => void;
}

/**
 * Erase synced reading activity (server rows) together with its local copies.
 * Irreversible: the consent choice is withdrawn first (so nothing uploads
 * while the erase runs and the UI reflects it even if the request fails), then
 * the server rows are deleted for the signed-in reader, then the device store
 * and queued uploads are cleared so nothing re-uploads them. Consent can be
 * granted again in Settings.
 */
export function ReadingActivityErase({ onConsentWithdrawn }: ReadingActivityEraseProps) {
  const { t } = useTranslation();
  const sessionToken = useAuthStore((s) => s.sessionToken);
  const [state, setState] = useState<EraseState>({ status: 'idle' });

  const erase = async () => {
    if (!sessionToken || state.status === 'busy') return;
    setState({ status: 'busy' });
    setReadingActivityConsent('denied');
    onConsentWithdrawn?.();
    try {
      const result = await apiRequest<{ deleted: number }>('/api/books/insights/sync', {
        method: 'DELETE',
        token: sessionToken,
        body: JSON.stringify({ confirm: true }),
      });
      closeDb();
      await deleteLocalReadingInsights();
      setState({ status: 'done', deleted: result.deleted });
    } catch (err) {
      setState({
        status: 'failed',
        message: err instanceof Error ? err.message : t('settings.privacy.eraseFailed'),
      });
    }
  };

  return (
    <div className="mt-4 border-t border-border pt-4">
      <p className="text-sm text-foreground-muted">{t('settings.privacy.eraseHint')}</p>
      <button
        type="button"
        onClick={() => void erase()}
        disabled={!sessionToken || state.status === 'busy'}
        className="mt-2 min-h-11 rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-background transition-colors disabled:opacity-50"
      >
        {state.status === 'busy' ? t('settings.privacy.erasing') : t('settings.privacy.erase')}
      </button>
      {state.status === 'done' && (
        <p role="status" className="mt-2 text-sm text-foreground">
          {t('settings.privacy.eraseDone', { count: state.deleted })}
        </p>
      )}
      {state.status === 'failed' && (
        <p role="alert" className="mt-2 text-sm text-accent-error">
          {t('settings.privacy.eraseFailed')} {state.message}
        </p>
      )}
    </div>
  );
}
