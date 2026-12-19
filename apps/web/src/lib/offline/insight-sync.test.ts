import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { uploadInsightBuckets, chunkInsightBatches } from './insight-sync';
import { syncReadingInsight } from './sync-item';
import { apiRequest, api } from '../api';
import { markReadingInsightSynced } from './db';
import {
  READING_ACTIVITY_CONSENT_STORAGE_KEY,
  getReadingActivityConsent,
  setReadingActivityConsent,
} from '../reading-activity-consent';
import { useAuthStore } from '@/stores/auth';
import type { SyncQueueItem } from './db';

vi.mock('../api', () => ({
  apiRequest: vi.fn().mockResolvedValue({ ok: true }),
  api: { post: vi.fn().mockResolvedValue({ ok: true, status: 200 }) },
}));

vi.mock('./db', () => ({
  markReadingInsightSynced: vi.fn().mockResolvedValue(undefined),
  saveProgress: vi.fn().mockResolvedValue(undefined),
  getUnsyncedProgress: vi.fn().mockResolvedValue([]),
}));

const pending = [{ date: '2026-12-18', activeMinutes: 5, activePages: 2, lastUpdated: 1 }];

function insightItem(): SyncQueueItem {
  return {
    id: 'item-1',
    type: 'reading-insight',
    payload: {
      bookId: 'book-1',
      buckets: [{ date: '2026-12-18', activeMinutes: 5, activePages: 2 }],
      mutationId: 'm1',
    },
  } as SyncQueueItem;
}

describe('reading-activity consent gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem(READING_ACTIVITY_CONSENT_STORAGE_KEY);
    useAuthStore.setState({ sessionToken: 'tok-123' });
  });

  afterEach(() => {
    localStorage.removeItem(READING_ACTIVITY_CONSENT_STORAGE_KEY);
  });

  it('defaults to no consent', () => {
    expect(getReadingActivityConsent()).toBeNull();
  });

  it('does not upload pending buckets without consent and keeps them pending', async () => {
    await uploadInsightBuckets('book-1', pending, 'tok-123');

    expect(apiRequest).not.toHaveBeenCalled();
    expect(markReadingInsightSynced).not.toHaveBeenCalled();
  });

  it('does not upload after consent is explicitly denied', async () => {
    setReadingActivityConsent('denied');

    await uploadInsightBuckets('book-1', pending, 'tok-123');

    expect(apiRequest).not.toHaveBeenCalled();
    expect(markReadingInsightSynced).not.toHaveBeenCalled();
  });

  it('uploads and acknowledges after consent is granted', async () => {
    setReadingActivityConsent('granted');

    await uploadInsightBuckets('book-1', pending, 'tok-123');

    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(markReadingInsightSynced).toHaveBeenCalledWith('book-1', '2026-12-18', 1);
  });

  it('does not replay a queued insight mutation without consent', async () => {
    await syncReadingInsight(insightItem());

    expect(api.post).not.toHaveBeenCalled();
  });

  it('replays a queued insight mutation after consent is granted', async () => {
    setReadingActivityConsent('granted');

    await syncReadingInsight(insightItem());

    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('a withdrawal stops a queued retry that was granted earlier', async () => {
    setReadingActivityConsent('granted');
    setReadingActivityConsent('denied');

    await syncReadingInsight(insightItem());

    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('chunkInsightBatches', () => {
  it('rejects a non-positive batch size', () => {
    expect(() => chunkInsightBatches([1], 0)).toThrow();
  });
});
