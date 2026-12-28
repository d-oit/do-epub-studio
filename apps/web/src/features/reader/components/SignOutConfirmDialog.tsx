import { ConfirmDialog } from '../../../components/ui';
import { useTranslation } from '../../../hooks/useTranslation';

interface SignOutConfirmDialogProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * F4: sign-out erases device-local data (encrypted annotations, offline
 * books, cached book content), so it is gated behind this confirmation
 * dialog instead of firing straight from the toolbar. Extracted as its own
 * component (same pattern as PortabilityDialog) to keep ReaderPage small.
 */
export function SignOutConfirmDialog({ isOpen, onConfirm, onCancel }: SignOutConfirmDialogProps) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      isOpen={isOpen}
      title={t('reader.signOutConfirm.title')}
      description={t('reader.signOutConfirm.description')}
      confirmLabel={t('reader.signOut')}
      cancelLabel={t('common.cancel')}
      variant="danger"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
