import { describe, it, expect, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useReadingTimer } from '../features/reader/hooks/useReadingTimer';
import {
  getReadingInsight,
  clearAllEncryptedData,
  closeDb,
  setTokenOverride,
} from '../lib/offline/db';

const BOOK_ID = 'book-timer-lifecycle';

function dayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

describe('useReadingTimer real lifecycle', () => {
  afterEach(async () => {
    setTokenOverride(null);
    await clearAllEncryptedData();
    closeDb();
  });

  it('persists reading activity through the real load callback and the unmount flush', async () => {
    setTokenOverride('test-token-timer');
    const { result, unmount } = renderHook(() => useReadingTimer(BOOK_ID));

    act(() => {
      result.current.markLoaded();
      result.current.markPageRead();
    });

    unmount();

    await waitFor(async () => {
      const entry = await getReadingInsight(BOOK_ID, dayKey());
      expect(entry?.activePages).toBe(1);
    });
  });
});
