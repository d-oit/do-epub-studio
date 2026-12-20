import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { SettingsPage } from '../features/settings/SettingsPage';
import { usePreferencesStore } from '../stores/preferences';
import { useAuthStore } from '../stores/auth';
import {
  READING_ACTIVITY_CONSENT_STORAGE_KEY,
  getReadingActivityConsent,
  setReadingActivityConsent,
} from '../lib/reading-activity-consent';
import { TELEMETRY_CONSENT_STORAGE_KEY } from '../lib/telemetry-consent';

vi.mock('../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../components/StorageQuota', () => ({
  StorageQuota: () => <div data-testid="storage-quota" />,
}));

vi.mock('../components/LocaleSwitcher', () => ({
  LocaleSwitcher: () => <div data-testid="locale-switcher" />,
}));

const mockDeleteLocalReadingInsights = vi.fn().mockResolvedValue(undefined);
vi.mock('../lib/offline/db', () => ({
  closeDb: vi.fn(),
  deleteLocalReadingInsights: () => mockDeleteLocalReadingInsights(),
}));

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../lib/api', () => ({ apiRequest }));

function renderSettings() {
  return render(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
  );
}

function resetStores() {
  usePreferencesStore.setState({
    reader: {
      theme: 'system',
      fontFamily: 'serif',
      fontSize: 'medium',
      lineHeight: 2,
      pageWidth: 'normal',
      direction: 'default',
      writingMode: 'horizontal-tb',
      aiEnabled: false,
    },
  });
  useAuthStore.setState({
    isAdmin: false,
  });
}

describe('SettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  it('renders settings title', () => {
    renderSettings();
    expect(screen.getByText('settings.title')).toBeInTheDocument();
  });

  it('renders theme options', () => {
    renderSettings();
    expect(screen.getByText('reader.settings.theme.light')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.theme.dark')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.theme.sepia')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.theme.system')).toBeInTheDocument();
  });

  it('renders font size options', () => {
    renderSettings();
    expect(screen.getByText('reader.settings.fontSize.small')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.fontSize.medium')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.fontSize.large')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.fontSize.xlarge')).toBeInTheDocument();
  });

  it('renders font family options', () => {
    renderSettings();
    expect(screen.getByText('reader.settings.fontFamily.serif')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.fontFamily.sans-serif')).toBeInTheDocument();
    expect(screen.getByText('reader.settings.fontFamily.monospace')).toBeInTheDocument();
  });

  it('renders locale switcher', () => {
    renderSettings();
    expect(screen.getByTestId('locale-switcher')).toBeInTheDocument();
  });

  it('renders storage quota component', () => {
    renderSettings();
    expect(screen.getByTestId('storage-quota')).toBeInTheDocument();
  });

  it('theme button has aria-pressed for selected state', () => {
    renderSettings();
    const systemBtn = screen.getByText('reader.settings.theme.system');
    expect(systemBtn).toHaveAttribute('aria-pressed', 'true');
    const lightBtn = screen.getByText('reader.settings.theme.light');
    expect(lightBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('clicking theme button changes selection', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByText('reader.settings.theme.dark'));
    expect(screen.getByText('reader.settings.theme.dark')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('reader.settings.theme.light')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('renders all three main sections', () => {
    renderSettings();
    expect(screen.getByText('settings.readerPreferences')).toBeInTheDocument();
    expect(screen.getByText('settings.readerPreferencesHint')).toBeInTheDocument();
    expect(screen.getByTestId('storage-quota')).toBeInTheDocument();
    expect(screen.getByText('settings.account')).toBeInTheDocument();
  });

  it('renders theme switcher and locale switcher', () => {
    renderSettings();
    expect(screen.getByText('reader.settings.theme.light')).toBeInTheDocument();
    expect(screen.getByTestId('locale-switcher')).toBeInTheDocument();
  });

  it('renders admin badge when isAdmin is true', () => {
    useAuthStore.setState({ isAdmin: true });
    renderSettings();
    expect(screen.getByText('settings.adminBadge')).toBeInTheDocument();
  });

  it('does not render admin badge when isAdmin is false', () => {
    useAuthStore.setState({ isAdmin: false });
    renderSettings();
    expect(screen.queryByText('settings.adminBadge')).not.toBeInTheDocument();
  });

  it('renders line height options', () => {
    renderSettings();
    expect(screen.getByText('settings.lineHeight')).toBeInTheDocument();
  });

  it('renders page width options', () => {
    renderSettings();
    expect(screen.getByText('settings.pageWidth')).toBeInTheDocument();
  });

  it('renders direction options', () => {
    renderSettings();
    expect(screen.getByText('reader.settings.direction')).toBeInTheDocument();
  });

  it('renders writing mode options', () => {
    renderSettings();
    expect(screen.getByText('reader.settings.writingMode')).toBeInTheDocument();
  });

  it('reading activity sync is off by default and toggling it stores the choice', async () => {
    localStorage.removeItem(READING_ACTIVITY_CONSENT_STORAGE_KEY);
    renderSettings();

    const checkbox = screen.getByLabelText('settings.privacy.readingActivityConsent');
    expect(checkbox).not.toBeChecked();

    await userEvent.click(checkbox);
    expect(getReadingActivityConsent()).toBe('granted');
    expect(checkbox).toBeChecked();

    await userEvent.click(checkbox);
    expect(getReadingActivityConsent()).toBe('denied');
  });

  it('withdraws consent before the server erase and keeps local data on failure', async () => {
    useAuthStore.setState({ sessionToken: 'tok-erase' });
    setReadingActivityConsent('granted');
    // The server request sees the consent already withdrawn; it then fails.
    apiRequest.mockImplementation(() => {
      expect(getReadingActivityConsent()).toBe('denied');
      return Promise.reject(new Error('server unavailable'));
    });
    renderSettings();

    expect(screen.getByLabelText('settings.privacy.readingActivityConsent')).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'settings.privacy.erase' }));

    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(getReadingActivityConsent()).toBe('denied');
    expect(screen.getByLabelText('settings.privacy.readingActivityConsent')).not.toBeChecked();
    expect(mockDeleteLocalReadingInsights).not.toHaveBeenCalled();
  });

  it('clears local insights and reports success after a successful erase', async () => {
    useAuthStore.setState({ sessionToken: 'tok-erase' });
    apiRequest.mockResolvedValue({ deleted: 2 });
    renderSettings();

    await userEvent.click(screen.getByRole('button', { name: 'settings.privacy.erase' }));

    expect(mockDeleteLocalReadingInsights).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('settings.privacy.eraseDone')).toBeInTheDocument();
    expect(getReadingActivityConsent()).toBe('denied');
    expect(screen.getByLabelText('settings.privacy.readingActivityConsent')).not.toBeChecked();
  });

  it('reading activity and diagnostics consent are independent', () => {
    localStorage.removeItem(READING_ACTIVITY_CONSENT_STORAGE_KEY);
    localStorage.setItem(TELEMETRY_CONSENT_STORAGE_KEY, 'granted');
    renderSettings();

    expect(screen.getByLabelText('settings.privacy.telemetryConsent')).toBeChecked();
    expect(screen.getByLabelText('settings.privacy.readingActivityConsent')).not.toBeChecked();
    localStorage.removeItem(TELEMETRY_CONSENT_STORAGE_KEY);
  });
});
