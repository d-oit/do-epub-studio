import { useState } from 'react';

import { Button, Modal, Spinner } from '@do-epub-studio/ui';

import { useTranslation } from '../../../hooks/useTranslation';
import { formatDate as formatLocaleDate } from '../../../lib/i18n-format';
import { GRANT_MODES } from './types';
import type { Grant } from './types';

// ---------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------

function modeLabel(mode: string): string {
  const found = GRANT_MODES.find((m) => m.value === mode);
  return found ? found.label : mode;
}

function formatDate(dateStr: string | null, neverLabel: string): string {
  if (!dateStr) return neverLabel;
  return formatLocaleDate(new Date(dateStr));
}

function isExpired(grant: Grant): boolean {
  if (grant.revokedAt) return true;
  if (grant.expiresAt) return new Date(grant.expiresAt) < new Date();
  return false;
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface GrantListProps {
  grants: Grant[];
  isLoadingGrants: boolean;
  selectedBookId: string;
  onEdit: (grant: Grant) => void;
  onRevoke: (grant: Grant) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function GrantList({
  grants,
  isLoadingGrants,
  selectedBookId,
  onEdit,
  onRevoke,
}: GrantListProps) {
  const { t } = useTranslation();
  const [revokingGrant, setRevokingGrant] = useState<Grant | null>(null);

  const handleConfirmRevoke = () => {
    if (revokingGrant) {
      onRevoke(revokingGrant);
      setRevokingGrant(null);
    }
  };

  // Empty prompt when no book is selected
  if (!selectedBookId && !isLoadingGrants) {
    return (
      <div className="paper-grain rounded-sm border border-dashed border-border px-6 py-16 text-center">
        <p className="text-foreground-muted">{t('grants.selectBookPrompt')}</p>
      </div>
    );
  }

  // Loading spinner
  if (isLoadingGrants && selectedBookId) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }

  // Empty grant list
  if (selectedBookId && !isLoadingGrants && grants.length === 0) {
    return (
      <div className="paper-grain rounded-sm border border-dashed border-border px-6 py-16 text-center">
        <p className="text-foreground-muted">{t('grants.noGrants')}</p>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-hidden rounded-sm border border-border bg-surface shadow-page">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-border">
            <thead className="bg-background-secondary">
              <tr>
                <th className="eyebrow px-4 py-3 text-left">{t('grants.table.email')}</th>
                <th className="eyebrow px-4 py-3 text-left">{t('grants.table.mode')}</th>
                <th className="eyebrow px-4 py-3 text-left">{t('grants.table.capabilities')}</th>
                <th className="eyebrow px-4 py-3 text-left">{t('grants.table.status')}</th>
                <th className="eyebrow px-4 py-3 text-left">{t('grants.table.expiry')}</th>
                <th className="eyebrow px-4 py-3 text-left">{t('grants.table.created')}</th>
                <th className="eyebrow px-4 py-3 text-right">{t('grants.table.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {grants.map((grant) => (
                <tr
                  key={grant.id}
                  className={
                    isExpired(grant) ? 'bg-background-tertiary/60' : 'hover:bg-background-secondary'
                  }
                >
                  <td className="px-4 py-3 text-sm text-foreground">{grant.email}</td>
                  <td className="px-4 py-3 text-sm">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-semantic-info/20 text-semantic-info-text">
                      {modeLabel(grant.mode)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm">
                    <div className="flex flex-wrap gap-1">
                      {grant.commentsAllowed && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-semantic-success/20 text-semantic-success-text">
                          {t('grants.capabilities.comments')}
                        </span>
                      )}
                      {grant.offlineAllowed && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-accent-secondary/20 text-accent-secondary">
                          {t('grants.capabilities.offline')}
                        </span>
                      )}
                      {grant.authoringAllowed && (
                        <span className="inline-flex items-center rounded-full bg-accent-secondary/20 px-2 py-0.5 text-xs font-medium text-accent-secondary">
                          {t('grants.capabilities.authoring')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm">
                    {grant.revokedAt ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-semantic-error/20 text-semantic-error-text">
                        {t('grants.status.revoked')}
                      </span>
                    ) : isExpired(grant) ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-semantic-warning/20 text-semantic-warning-text">
                        {t('grants.status.expired')}
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-semantic-success/20 text-semantic-success-text">
                        {t('grants.status.active')}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm text-foreground-muted">
                    {formatDate(grant.expiresAt, t('grants.never'))}
                  </td>
                  <td className="px-4 py-3 text-sm text-foreground-muted">
                    {formatDate(grant.createdAt, t('grants.never'))}
                  </td>
                  <td className="px-4 py-3 text-sm text-right">
                    <div className="flex justify-end space-x-2">
                      {!grant.revokedAt && (
                        <>
                          <button
                            onClick={() => onEdit(grant)}
                            className="touch-target px-2 py-0.5 text-semantic-info-text hover:opacity-80"
                          >
                            {t('grants.actions.edit')}
                          </button>
                          <button
                            onClick={() => setRevokingGrant(grant)}
                            className="touch-target px-2 py-0.5 text-semantic-error-text hover:opacity-80"
                          >
                            {t('grants.actions.revoke')}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Revoke confirmation modal */}
      <Modal
        isOpen={revokingGrant !== null}
        onClose={() => setRevokingGrant(null)}
        title={t('grants.revokeTitle')}
        footer={
          <div className="flex justify-end space-x-3">
            <Button variant="secondary" onClick={() => setRevokingGrant(null)}>
              {t('annotation.cancel')}
            </Button>
            <Button variant="danger" onClick={handleConfirmRevoke}>
              {t('grants.actions.revoke')}
            </Button>
          </div>
        }
      >
        <p className="text-sm text-foreground-muted">
          {/* eslint-disable-next-line i18next/no-literal-string -- template placeholder in .replace() */}
          {t('grants.revokeMessage').replace('{email}', revokingGrant?.email ?? '')}
        </p>
      </Modal>
    </>
  );
}
