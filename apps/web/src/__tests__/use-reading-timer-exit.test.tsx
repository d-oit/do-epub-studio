import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReadingInsightEntry } from '../lib/offline/db';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useReadingTimer } from '../features/reader/hooks/useReadingTimer';
import { useFlushInsightsOnExit } from '../features/reader/hooks/useInsightFlushes';
import { apiRequest } from '../lib/api';
import { saveReadingInsight, markReadingInsightSynced } from '../lib/offline/db';
import {
  READING_ACTIVITY_CONSENT_STORAGE_KEY,
  setReadingActivityConsent,
} from '../lib/reading-activity-consent';

// In-memory db mock: the storage write is fully controlled per test so the
// deferred-save sequencing between the exit flush and the server sync can be
// observed without IndexedDB scheduling.
const { insightStore } = vi.hoisted(() => ({
  insightStore: new Map<string, ReadingInsightEntry>(),
}));

vi.mock('../lib/offline/db', () => ({
  saveReadingInsight: vi.fn((entry: ReadingInsightEntry) => {
    insightStore.set(`${entry.bookId}:${entry.date}`, { ...entry });
    return Promise.resolve();
  }),
  markReadingInsightSynced: vi.fn(() => Promise.resolve()),
  getReadingInsight: vi.fn((bookId: string, date: string) =>
    Promise.resolve(insightStore.get(`${bookId}:${date}`)),
  ),
  getReadingInsightsForBook: vi.fn((bookId: string) =>
    Promise.resolve([...insightStore.values()].filter((e) => e.bookId === bookId)),
  ),
}));

vi.mock('../lib/offline', () => ({
  getReadingInsightsForBook: vi.fn((bookId: string) =>
    Promise.resolve([...insightStore.values()].filter((e) => e.bookId === bookId)),
  ),
  queueSync: vi.fn().mockResolvedValue(undefined),
  generateMutationId: vi.fn().mockReturnValue('mut-1'),
}));

const mockAuthState = { sessionToken: 'tok-123' as string | null };

vi.mock('../stores/auth', () => ({
  useAuthStore: Object.assign(
    vi.fn((selector?: (state: typeof mockAuthState) => unknown) =>
      selector ? selector(mockAuthState) : mockAuthState,
    ),
    {
      getState: () => mockAuthState,
      setState: (patch: Partial<typeof mockAuthState>) => Object.assign(mockAuthState, patch),
    },
  ),
}));

vi.mock('../stores', () => ({
  useReaderStore: Object.assign(
    vi.fn(() => ({ progress: { progressPercent: 0 } })),
    {
      getState: () => ({ progress: { progressPercent: 0 } }),
      setState: vi.fn(),
    },
  ),
}));

vi.mock('../lib/api', () => ({
  apiRequest: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('../lib/client-logger', () => ({
  logClientEvent: vi.fn(),
  createPerformanceMark: vi.fn(),
  measurePerformance: vi.fn(() => undefined),
}));

vi.mock('@do-epub-studio/shared', () => ({
  createTraceId: vi.fn().mockReturnValue('trace-1'),
  createSpanId: vi.fn().mockReturnValue('span-1'),
}));

function dayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

// Wires the same hook pair the reader mounts, so unmount exercises the real
// cleanup ordering: the timer's final flush and the exit-path upload.
function useReaderExit(bookId: string | null) {
  const { flush, syncToServer, ...timerApi } = useReadingTimer(bookId);
  useFlushInsightsOnExit(flush, syncToServer);
  return timerApi;
}

describe('reader insight exit sequencing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    insightStore.clear();
    mockAuthState.sessionToken = 'tok-123';
    // Uploading reading activity requires an explicit opt-in; these tests
    // exercise the sync sequencing, not the consent gate itself.
    setReadingActivityConsent('granted');
  });

  afterEach(() => {
    localStorage.removeItem(READING_ACTIVITY_CONSENT_STORAGE_KEY);
  });

  it('a deferred save proves server sync reads the final committed row', async () => {
    const { result, unmount } = renderHook(() => useReaderExit('book-1'));

    act(() => {
      result.current.markLoaded();
      result.current.markPageRead();
    });

    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    vi.mocked(saveReadingInsight).mockImplementationOnce((entry) =>
      saveGate.then(() => {
        insightStore.set(`${entry.bookId}:${entry.date}`, { ...entry });
      }),
    );

    unmount();
    expect(apiRequest).not.toHaveBeenCalled();

    releaseSave();
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());

    const callArgs = vi.mocked(apiRequest).mock.calls[0] as [string, { body: string }];
    const callBody = JSON.parse(callArgs[1].body);
    expect(callBody.buckets).toEqual([{ date: dayKey(), activeMinutes: 0, activePages: 1 }]);
  });

  it('logout prevents stale writes on exit', async () => {
    const { result, unmount } = renderHook(() => useReaderExit('book-1'));

    act(() => {
      result.current.markLoaded();
      result.current.markPageRead();
    });

    mockAuthState.sessionToken = null;
    vi.mocked(saveReadingInsight).mockRejectedValueOnce(
      new Error('Authentication required for sensitive offline storage'),
    );

    unmount();
    await waitFor(() => expect(saveReadingInsight).toHaveBeenCalled());

    expect(insightStore.size).toBe(0);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('without consent keeps the reading day local and uploads nothing', async () => {
    setReadingActivityConsent('denied');
    const { result, unmount } = renderHook(() => useReaderExit('book-1'));

    act(() => {
      result.current.markLoaded();
      result.current.markPageRead();
    });

    unmount();
    await waitFor(() => expect(insightStore.size).toBe(1));
    expect(insightStore.values().next().value?.activePages).toBe(1);
    expect(apiRequest).not.toHaveBeenCalled();
    expect(markReadingInsightSynced).not.toHaveBeenCalled();
  });

  it('unmount persists the session delta exactly once', async () => {
    const { result, unmount } = renderHook(() => useReaderExit('book-1'));

    act(() => {
      result.current.markLoaded();
      result.current.markPageRead();
      result.current.markPageRead();
    });

    unmount();
    await waitFor(() => expect(insightStore.size).toBe(1));

    expect(saveReadingInsight).toHaveBeenCalledTimes(1);
    expect(markReadingInsightSynced).toHaveBeenCalledTimes(1);
    const entry = [...insightStore.values()][0];
    expect(entry?.activePages).toBe(2);
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
  });
});
