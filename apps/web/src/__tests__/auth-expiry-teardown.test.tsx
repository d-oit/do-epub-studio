import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useAuthStore } from '../stores/auth';
import { addToSyncQueue, getSyncQueue, saveProgress, getProgress } from '../lib/offline/db';
import { apiRequest } from '../lib/api';

/**
 * End-to-end teardown contract for a 401 (issue #1599): the real API client
 * (not a mocked transport) drives the expiry path, so the actual wipe
 * behavior — including what survives for reauthentication — is what a
 * browser would run. Only the network layer is mocked.
 */
describe('auth expiry teardown', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('wipes queued work on a 401 from the current session and re-login starts clean', async () => {
    useAuthStore.setState({ sessionToken: 'expired-token' });

    await addToSyncQueue({
      id: 'queue-item-1',
      type: 'progress',
      payload: { bookId: 'b1', cfi: 'cfi', percentage: 50, mutationId: 'm1' },
      mutationId: 'm1',
      createdAt: 100,
      attempts: 0,
    });
    await saveProgress({
      id: 'p1',
      bookId: 'b1',
      cfi: 'epubcfi(/6/1)',
      percentage: 50,
      lastRead: 1,
      synced: false,
      mutationId: 'm1',
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(
      apiRequest('/api/books/b1/progress', { method: 'PUT', token: 'expired-token' }),
    ).rejects.toThrow();

    await vi.waitFor(() => {
      expect(useAuthStore.getState().sessionToken).toBeNull();
    });

    await vi.waitFor(async () => {
      expect(await getSyncQueue()).toEqual([]);
      expect(await getProgress('b1')).toBeUndefined();
    });

    // A freshly authenticated session gets a usable, empty store.
    useAuthStore.setState({ sessionToken: 'new-session-token' });
    await saveProgress({
      id: 'p2',
      bookId: 'b1',
      cfi: 'epubcfi(/6/1)',
      percentage: 10,
      lastRead: 2,
      synced: false,
      mutationId: 'm2',
    });
    expect(await getProgress('b1')).toBeDefined();
  });
});
