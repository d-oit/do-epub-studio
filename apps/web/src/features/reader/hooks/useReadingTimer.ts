import { useEffect, useRef, useCallback } from 'react';
import { ReadingTimer, computeInsightSummary } from '../../../lib/offline/reading-insights';
import { useReaderStore } from '../../../stores';
import { useAuthStore } from '../../../stores/auth';
import { apiRequest } from '../../../lib/api';
import { createTraceId, createSpanId } from '@do-epub-studio/shared';
import { logClientEvent } from '../../../lib/client-logger';
import { getAllReadingInsights, queueSync, generateMutationId } from '../../../lib/offline';

interface InsightSummary {
  totalActiveMinutes: number;
  totalActivePages: number;
  estimatedMinutesRemaining: number | null;
  currentStreakDays: number;
  recentActivity: { date: string; activeMinutes: number; activePages: number }[];
  chapterDurations: { href: string; activeMinutes: number }[];
  readingSpeedWpm: number | null;
}

export function useReadingTimer(bookId: string | null) {
  const timerRef = useRef<ReadingTimer | null>(null);
  const finalFlushRef = useRef<Promise<void> | null>(null);
  const { progress } = useReaderStore();
  const sessionToken = useAuthStore((s) => s.sessionToken);

  useEffect(() => {
    if (!bookId) return;
    timerRef.current = new ReadingTimer(bookId);
    return () => {
      const timer = timerRef.current;
      timerRef.current = null;
      if (!timer) return;
      timer.destroy();
      // One cleanup path owns the final flush; a later sync awaits it.
      finalFlushRef.current = timer.flush().catch(() => undefined);
    };
  }, [bookId]);

  const markLoaded = useCallback(() => {
    timerRef.current?.markLoaded();
  }, []);

  const markPageRead = useCallback(() => {
    timerRef.current?.markPageRead();
  }, []);

  const setChapter = useCallback((href: string | null, wordCount?: number) => {
    timerRef.current?.setChapter(href, wordCount);
  }, []);

  const flush = useCallback(async () => {
    await (timerRef.current?.flush() ?? finalFlushRef.current);
  }, []);

  const syncToServer = useCallback(async () => {
    if (!sessionToken || !bookId) return;

    const entries = await getAllReadingInsights();
    const bookEntries = entries.filter((e) => e.bookId === bookId);

    if (bookEntries.length === 0) return;

    try {
      await apiRequest(`/api/books/${bookId}/insights/sync`, {
        method: 'POST',
        token: sessionToken,
        body: JSON.stringify({
          bookId,
          buckets: bookEntries.map((e) => ({
            date: e.date,
            activeMinutes: e.activeMinutes,
            activePages: e.activePages,
          })),
        }),
      });
    } catch (e) {
      const syncError = e instanceof Error ? e : new Error(String(e));
      logClientEvent({
        level: 'warn',
        event: 'reader.insight_sync_failed',
        traceId: createTraceId(),
        spanId: createSpanId(),
        error: { name: syncError.name, message: syncError.message, stack: syncError.stack },
        metadata: { bookId },
      });
      // Enqueue retry instead of silently dropping
      const mutationId = generateMutationId();
      await queueSync(
        'reading-insight',
        {
          bookId,
          buckets: bookEntries.map((e) => ({
            date: e.date,
            activeMinutes: e.activeMinutes,
            activePages: e.activePages,
          })),
          mutationId,
        },
        mutationId,
      );
    }
  }, [bookId, sessionToken]);

  const getSummary = useCallback(async (): Promise<InsightSummary> => {
    if (!bookId) {
      return {
        totalActiveMinutes: 0,
        totalActivePages: 0,
        estimatedMinutesRemaining: null,
        currentStreakDays: 0,
        recentActivity: [],
        chapterDurations: [],
        readingSpeedWpm: null,
      };
    }
    return computeInsightSummary(bookId, progress.progressPercent);
  }, [bookId, progress.progressPercent]);

  return { markLoaded, markPageRead, setChapter, flush, syncToServer, getSummary };
}
