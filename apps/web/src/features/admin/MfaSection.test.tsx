import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MfaSection } from './MfaSection';
import type { AdminMfaStatus } from './mfa';

const {
  mockFetchMfaStatus,
  mockPerformPasskeyEnroll,
  mockPerformPasskeyAuth,
  mockRegenerateRecoveryCodes,
  mockRemovePasskey,
  mockStepUpExecute,
} = vi.hoisted(() => ({
  mockFetchMfaStatus: vi.fn(),
  mockPerformPasskeyEnroll: vi.fn(),
  mockPerformPasskeyAuth: vi.fn(),
  mockRegenerateRecoveryCodes: vi.fn(),
  mockRemovePasskey: vi.fn(),
  mockStepUpExecute: vi.fn((fn: (tok: string) => Promise<unknown>) => fn('step-up-token')),
}));

const stableT = (key: string, params?: Record<string, string | number>) => {
  if (!params) return key;
  const entries = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${key}(${entries})`;
};

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: stableT }),
}));

vi.mock('./step-up', () => ({
  useAdminStepUp: () => ({
    execute: mockStepUpExecute,
    modal: null,
  }),
}));

vi.mock('./mfa', () => ({
  fetchMfaStatus: mockFetchMfaStatus,
  performPasskeyEnroll: mockPerformPasskeyEnroll,
  performPasskeyAuth: mockPerformPasskeyAuth,
  regenerateRecoveryCodes: mockRegenerateRecoveryCodes,
  removePasskey: mockRemovePasskey,
}));

const UNENROLLED_STATUS: AdminMfaStatus = {
  mfaEnrolled: false,
  method: null,
  enrolledAt: null,
  passkeys: [],
  recoveryCodesPresent: false,
};

const ENROLLED_STATUS: AdminMfaStatus = {
  mfaEnrolled: true,
  method: 'passkey',
  enrolledAt: '2026-11-01T00:00:00.000Z',
  passkeys: [
    { id: 'cred-12345678', displayName: 'Work YubiKey', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'cred-abcdef99', displayName: null, createdAt: '2026-11-02T00:00:00.000Z' },
  ],
  recoveryCodesPresent: true,
};

describe('MfaSection', () => {
  let mockWriteText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetAllMocks();
    mockStepUpExecute.mockImplementation((fn: (tok: string) => Promise<unknown>) =>
      fn('step-up-token'),
    );
    mockWriteText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText: mockWriteText },
    });
  });

  it('shows load error when fetchMfaStatus fails', async () => {
    mockFetchMfaStatus.mockRejectedValueOnce(new Error('network down'));

    render(<MfaSection />);

    expect(await screen.findByRole('alert')).toHaveTextContent('security.mfa.loadFailed');
  });

  it('enrolls a first passkey and displays one-time recovery codes with copy actions', async () => {
    mockFetchMfaStatus
      .mockResolvedValueOnce(UNENROLLED_STATUS)
      .mockResolvedValueOnce(ENROLLED_STATUS);
    mockPerformPasskeyEnroll.mockResolvedValueOnce({
      token: 'rotated-tok',
      deviceId: 'cred-12345678',
      recoveryCodes: ['CODE-AAAA', 'CODE-BBBB'],
    });

    render(<MfaSection />);

    expect(await screen.findByText('security.mfa.noEnrolled')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'security.mfa.enroll' }));
    fireEvent.change(screen.getByLabelText(/admin\.stepUp\.currentPassword/), {
      target: { value: 'super-secret-pw' },
    });
    fireEvent.change(screen.getByLabelText(/security\.mfa\.passkeyName/), {
      target: { value: 'Work YubiKey' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));

    await waitFor(() => {
      expect(mockPerformPasskeyEnroll).toHaveBeenCalledWith('super-secret-pw', 'Work YubiKey');
    });

    expect(await screen.findByText('CODE-AAAA')).toBeInTheDocument();
    expect(screen.getByText('CODE-BBBB')).toBeInTheDocument();

    const [firstCopyButton] = screen.getAllByRole('button', { name: 'security.recovery.copy' });
    if (!firstCopyButton) throw new Error('expected copy button');
    fireEvent.click(firstCopyButton);
    await waitFor(() => {
      expect(mockWriteText).toHaveBeenCalledWith('CODE-AAAA');
      expect(screen.getByText('security.recovery.codeCopied')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'security.recovery.copyAll' }));
    await waitFor(() => {
      expect(mockWriteText).toHaveBeenCalledWith('CODE-AAAA\nCODE-BBBB');
      expect(screen.getByText('security.recovery.copied')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'security.recovery.close' }));
    expect(screen.queryByText('CODE-AAAA')).not.toBeInTheDocument();
  });

  it('adds another passkey without new recovery codes and shows enrollSuccess info', async () => {
    mockFetchMfaStatus.mockResolvedValue(ENROLLED_STATUS);
    mockPerformPasskeyEnroll.mockResolvedValueOnce({
      token: 'rotated-tok',
      deviceId: 'cred-new',
      recoveryCodes: undefined,
    });

    render(<MfaSection />);

    expect(await screen.findByText('Work YubiKey')).toBeInTheDocument();
    // Passkey without displayName falls back to truncated id.
    expect(screen.getByText('cred-abc')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'security.mfa.addAnother' }));
    fireEvent.change(screen.getByLabelText(/admin\.stepUp\.currentPassword/), {
      target: { value: 'pw-123' },
    });
    const form = screen.getByLabelText(/admin\.stepUp\.currentPassword/).closest('form');
    if (!form) throw new Error('expected password form');
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockPerformPasskeyEnroll).toHaveBeenCalledWith('pw-123', undefined);
    });
    expect(await screen.findByRole('status')).toHaveTextContent('security.mfa.enrollSuccess');
  });

  it('handles passkey step-up authentication success and failure', async () => {
    mockFetchMfaStatus.mockResolvedValue(ENROLLED_STATUS);
    mockPerformPasskeyAuth
      .mockResolvedValueOnce('mfa-token')
      .mockRejectedValueOnce(new Error('no'));

    render(<MfaSection />);

    const authBtn = await screen.findByRole('button', { name: 'security.mfa.authenticate' });
    fireEvent.click(authBtn);
    expect(await screen.findByRole('status')).toHaveTextContent('security.mfa.authSuccess');

    fireEvent.click(authBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent('security.mfa.authFailed');
  });

  it('regenerates recovery codes and removes a passkey through confirm + password modals', async () => {
    const [firstPasskey] = ENROLLED_STATUS.passkeys;
    if (!firstPasskey) throw new Error('expected fixture passkey');
    const singleKeyStatus: AdminMfaStatus = {
      ...ENROLLED_STATUS,
      passkeys: [firstPasskey],
    };
    mockFetchMfaStatus
      .mockResolvedValueOnce(singleKeyStatus)
      .mockResolvedValueOnce(UNENROLLED_STATUS);
    mockRegenerateRecoveryCodes.mockResolvedValueOnce({ recoveryCodes: ['NEW-1111'] });
    mockRemovePasskey.mockResolvedValueOnce(undefined);

    render(<MfaSection />);

    // Regenerate recovery codes
    const regenBtn = await screen.findByRole('button', { name: 'security.mfa.regenerate' });
    fireEvent.click(regenBtn);
    fireEvent.change(screen.getByLabelText(/admin\.stepUp\.currentPassword/), {
      target: { value: 'pw-regen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));

    expect(await screen.findByText('NEW-1111')).toBeInTheDocument();

    // Remove passkey: cancel confirm dialog first, then confirm
    const removeBtn = screen.getByRole('button', { name: 'security.mfa.remove Work YubiKey' });
    fireEvent.click(removeBtn);
    const confirmDialog = screen.getByRole('dialog', {
      name: 'security.mfa.removeConfirmTitle',
    });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'admin.stepUp.cancel' }));

    fireEvent.click(removeBtn);
    const confirmDialog2 = screen.getByRole('dialog', {
      name: 'security.mfa.removeConfirmTitle',
    });
    fireEvent.click(within(confirmDialog2).getByRole('button', { name: 'security.mfa.remove' }));

    const pwDialog = screen.getByRole('dialog', { name: 'security.mfa.title' });
    fireEvent.change(within(pwDialog).getByLabelText(/admin\.stepUp\.currentPassword/), {
      target: { value: 'pw-remove' },
    });
    fireEvent.click(within(pwDialog).getByRole('button', { name: 'admin.stepUp.confirm' }));

    await waitFor(() => {
      expect(mockRemovePasskey).toHaveBeenCalledWith('cred-12345678', 'pw-remove');
    });
    expect(await screen.findByRole('status')).toHaveTextContent('security.mfa.removeSuccess');
    // Removing the last passkey clears displayed recovery codes.
    expect(screen.queryByText('NEW-1111')).not.toBeInTheDocument();
  });

  it('surfaces actionFailed error and tolerates clipboard rejection', async () => {
    mockWriteText.mockRejectedValue(new Error('clipboard blocked'));
    mockFetchMfaStatus.mockResolvedValue(ENROLLED_STATUS);
    mockRegenerateRecoveryCodes
      .mockRejectedValueOnce(new Error('bad password'))
      .mockResolvedValueOnce({ recoveryCodes: ['FAIL-COPY'] });

    render(<MfaSection />);

    const regenBtn = await screen.findByRole('button', { name: 'security.mfa.regenerate' });
    fireEvent.click(regenBtn);
    fireEvent.change(screen.getByLabelText(/admin\.stepUp\.currentPassword/), {
      target: { value: 'wrong-pw' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));

    await waitFor(() => {
      expect(screen.getAllByRole('alert')[0]).toHaveTextContent('security.mfa.actionFailed');
    });

    // Retry succeeds and clipboard failures are handled without throwing.
    fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));
    expect(await screen.findByText('FAIL-COPY')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'security.recovery.copy' }));
    fireEvent.click(screen.getByRole('button', { name: 'security.recovery.copyAll' }));
    await waitFor(() => {
      expect(mockWriteText).toHaveBeenCalledTimes(2);
    });
  });
});
