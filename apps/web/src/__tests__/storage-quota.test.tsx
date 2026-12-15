import type React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { StorageQuota } from '../components/StorageQuota';
import { defined } from './helpers';

// A fresh `t` per render would change `refresh`'s identity every render, so
// `useEffect([refresh])` would re-trigger the estimate fetch in a loop and
// `act` could never drain. Hoist one stable translator for every render.
const { translate } = vi.hoisted(() => ({ translate: (key: string) => key }));

vi.mock('../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: translate }),
}));

vi.mock('../components/ui', () => ({
  ConfirmDialog: ({
    isOpen,
    onCancel,
    onConfirm,
    title,
    description,
    confirmLabel,
    cancelLabel,
  }: Record<string, unknown>) =>
    isOpen ? (
      <div role="dialog">
        <h2>{title as string}</h2>
        <p>{description as string}</p>
        <button type="button" onClick={onCancel as React.MouseEventHandler<HTMLButtonElement>}>
          {(cancelLabel as string) || 'cancel'}
        </button>
        <button type="button" onClick={onConfirm as React.MouseEventHandler<HTMLButtonElement>}>
          {(confirmLabel as string) || 'confirm'}
        </button>
      </div>
    ) : null,
}));

const { clearDisposableCaches, resetLocalReadingData, getPendingSyncWorkCount } = vi.hoisted(
  () => ({
    clearDisposableCaches: vi.fn(),
    resetLocalReadingData: vi.fn(),
    getPendingSyncWorkCount: vi.fn(),
  }),
);

vi.mock('../lib/offline/cache-cleanup', () => ({ clearDisposableCaches }));
vi.mock('../lib/offline/local-reset', () => ({
  getPendingSyncWorkCount,
  resetLocalReadingData,
}));

describe('StorageQuota', () => {
  let mockEstimate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Mock navigator.storage
    mockEstimate = vi.fn();
    Object.defineProperty(navigator, 'storage', {
      value: { estimate: mockEstimate },
      writable: true,
      configurable: true,
    });

    clearDisposableCaches.mockResolvedValue({ removed: [], failed: [], skipped: 0 });
    getPendingSyncWorkCount.mockResolvedValue(0);
    resetLocalReadingData.mockResolvedValue({
      pendingWork: 0,
      dbDeleted: true,
      blocked: false,
      dbError: null,
      removedCaches: [],
      failedCaches: [],
    });
  });

  it('shows loading skeleton initially', () => {
    mockEstimate.mockReturnValue(new Promise(() => {}));
    render(<StorageQuota />);
    // Loading state shows skeleton animation, no title text
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(
      screen.getByText((_, element) => element?.className?.includes('animate-pulse') === true),
    ).toBeInTheDocument();
  });

  it('renders used and available bytes', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('storage.used'))).toBeInTheDocument();
    });
    expect(
      screen.getByText((content) => content.includes('storage.available')),
    ).toBeInTheDocument();
    expect(screen.getByText((content) => content.includes('50.0 MB'))).toBeInTheDocument();
    expect(screen.getByText((content) => content.includes('100.0 MB'))).toBeInTheDocument();
  });

  it('renders progress bar with correct aria attributes', async () => {
    mockEstimate.mockResolvedValue({ usage: 500 * 1024 * 1024, quota: 1000 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '50');
      expect(bar).toHaveAttribute('aria-valuemin', '0');
      expect(bar).toHaveAttribute('aria-valuemax', '100');
    });
  });

  it('shows warning when usage is >80%', async () => {
    mockEstimate.mockResolvedValue({ usage: 900 * 1024 * 1024, quota: 1000 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByText('storage.highUsage')).toBeInTheDocument();
    });
  });

  it('does not show warning when usage is <=80%', async () => {
    mockEstimate.mockResolvedValue({ usage: 500 * 1024 * 1024, quota: 1000 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    });
    expect(screen.queryByText('storage.highUsage')).not.toBeInTheDocument();
  });

  it('shows unsupported error when navigator.storage.estimate is unavailable', async () => {
    Object.defineProperty(navigator, 'storage', {
      value: {},
      writable: true,
      configurable: true,
    });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByText('storage.unsupported')).toBeInTheDocument();
    });
  });

  it('shows unsupported error when estimate throws', async () => {
    mockEstimate.mockRejectedValue(new Error('not available'));

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByText('storage.unsupported')).toBeInTheDocument();
    });
  });

  it('shows clear button disabled when usage is 0', async () => {
    mockEstimate.mockResolvedValue({ usage: 0, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      const btn = screen.getByRole('button', { name: 'storage.clearButton' });
      expect(btn).toBeDisabled();
    });
  });

  it('clear button opens confirm dialog when clicked', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  it('clear action delegates to the disposable-cache cleanup module', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    clearDisposableCaches.mockResolvedValue({ removed: ['images'], failed: [], skipped: 2 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    // Open confirm dialog
    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    // Click confirm button inside dialog (second button in the dialog)
    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(clearDisposableCaches).toHaveBeenCalledTimes(1);
      expect(resetLocalReadingData).not.toHaveBeenCalled();
    });
  });

  it('clear action reports partial failure when a cache cannot be deleted', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    clearDisposableCaches.mockResolvedValue({ removed: [], failed: ['images'], skipped: 0 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByText('storage.clearPartial')).toBeInTheDocument();
    });
    expect(screen.queryByText('storage.cleared')).not.toBeInTheDocument();
  });

  it('shows cleared message after clearing', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByText('storage.cleared')).toBeInTheDocument();
    });
  });

  it('sets up auto-dismiss timer for cleared message', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    try {
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
      });

      fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      const confirmBtn = dialog.querySelectorAll('button')[1];
      fireEvent.click(defined(confirmBtn));
      // Let the clear flow's continuations land inside act() (cleared message +
      // auto-dismiss timer + post-clear refresh); they otherwise resolve after
      // the click's act scope.
      await act(async () => {
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByText('storage.cleared')).toBeInTheDocument();
      });

      // Verify that a setTimeout was registered with the 3-second auto-dismiss delay
      const timeoutCall = setTimeoutSpy.mock.calls.find(([, ms]) => ms === 3000);
      expect(timeoutCall).toBeDefined();

      // Execute the auto-dismiss callback to verify it clears the message
      const dismissCallback = (timeoutCall as unknown as [() => void])[0];
      act(() => {
        dismissCallback();
      });

      // After executing the timeout callback, the cleared message should be gone
      expect(screen.queryByText('storage.cleared')).not.toBeInTheDocument();
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('shows clearing text on button while clearing', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    const resolver: { resolve: () => void } = { resolve: () => {} };
    clearDisposableCaches.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolver.resolve = () => {
            resolve({ removed: ['images'], failed: [], skipped: 0 });
          };
        }),
    );

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearing' })).toBeInTheDocument();
    });

    // Let the in-flight clear settle inside act(): the follow-up updates
    // (cleared message + auto-dismiss timer) otherwise land after the test.
    await act(async () => {
      resolver.resolve();
      await Promise.resolve();
    });
    expect(await screen.findByText('storage.cleared')).toBeInTheDocument();
  });

  it('shows clear error when cache clear throws', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    clearDisposableCaches.mockRejectedValue(new Error('cache failure'));

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByText('storage.clearError')).toBeInTheDocument();
    });
  });

  it('clear action never deletes any IndexedDB database or triggers a reset', async () => {
    const mockDeleteDatabase = vi.fn();
    Object.defineProperty(window, 'indexedDB', {
      value: { ...window.indexedDB, deleteDatabase: mockDeleteDatabase },
      writable: true,
      configurable: true,
    });
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(clearDisposableCaches).toHaveBeenCalledTimes(1);
    });
    expect(mockDeleteDatabase).not.toHaveBeenCalled();
    expect(resetLocalReadingData).not.toHaveBeenCalled();
  });

  it('reset dialog shows pending unsynced work in its description', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    getPendingSyncWorkCount.mockResolvedValue(3);

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.resetButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.resetButton' }));

    await waitFor(() => {
      expect(getPendingSyncWorkCount).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText(/storage.resetConfirm/)).toBeInTheDocument();
    });
  });

  it('reset confirm wipes local data and reports success', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    resetLocalReadingData.mockResolvedValue({
      pendingWork: 2,
      dbDeleted: true,
      blocked: false,
      dbError: null,
      removedCaches: ['dl/book-1'],
      failedCaches: [],
    });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.resetButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.resetButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(resetLocalReadingData).toHaveBeenCalledTimes(1);
      expect(screen.getByText('storage.resetDone')).toBeInTheDocument();
    });
    expect(screen.queryByText('storage.resetBlocked')).not.toBeInTheDocument();
  });

  it('reset reports a blocked database deletion instead of success', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    resetLocalReadingData.mockResolvedValue({
      pendingWork: 1,
      dbDeleted: false,
      blocked: true,
      dbError: null,
      removedCaches: [],
      failedCaches: [],
    });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.resetButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.resetButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByText('storage.resetBlocked')).toBeInTheDocument();
    });
    expect(screen.queryByText('storage.resetDone')).not.toBeInTheDocument();
  });

  it('reset reports a failed database deletion instead of success', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });
    resetLocalReadingData.mockResolvedValue({
      pendingWork: 0,
      dbDeleted: false,
      blocked: false,
      dbError: 'Database deletion failed',
      removedCaches: [],
      failedCaches: [],
    });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.resetButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.resetButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByText('storage.resetError')).toBeInTheDocument();
    });
  });

  it('reset cancel does not wipe anything', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.resetButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.resetButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const cancelBtn = dialog.querySelectorAll('button')[0];
    fireEvent.click(defined(cancelBtn));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(resetLocalReadingData).not.toHaveBeenCalled();
  });

  it('refreshes estimate after clearing', async () => {
    // 100 * 1024 * 1024 = 104857600 → formatBytes = "100.0 MB"
    // 200 * 1024 * 1024 = 209715200 → formatBytes = "200.0 MB"
    // 10 * 1024 * 1024 = 10485760 → formatBytes = "10.0 MB"
    mockEstimate.mockResolvedValue({ usage: 100 * 1024 * 1024, quota: 200 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByText('100.0 MB')).toBeInTheDocument();
      expect(screen.getByText('200.0 MB')).toBeInTheDocument();
    });

    // Switch estimate to return lower usage after clearing
    mockEstimate.mockResolvedValue({ usage: 10 * 1024 * 1024, quota: 200 * 1024 * 1024 });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const confirmBtn = dialog.querySelectorAll('button')[1];
    fireEvent.click(defined(confirmBtn));

    await waitFor(() => {
      expect(screen.getByText('10.0 MB')).toBeInTheDocument();
    });
  });

  it('cancels confirm dialog when cancel is clicked', async () => {
    mockEstimate.mockResolvedValue({ usage: 50 * 1024 * 1024, quota: 100 * 1024 * 1024 });

    render(<StorageQuota />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'storage.clearButton' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'storage.clearButton' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const dialog = screen.getByRole('dialog');
    const cancelBtn = dialog.querySelectorAll('button')[0];
    fireEvent.click(defined(cancelBtn));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(clearDisposableCaches).not.toHaveBeenCalled();
  });
});
