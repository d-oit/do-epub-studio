import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReadingInsightEntry } from './db';
import { ReadingTimer, computeInsightSummary } from './reading-insights';
import { getReadingInsight, saveReadingInsight } from './db';

// In-memory db mock: IndexedDB (fake-indexeddb) reads/writes deadlock under
// vi.useFakeTimers because its internal scheduling relies on mocked timers.
// Unit tests here exercise the timer/summary logic against this store instead.
const { insightStore } = vi.hoisted(() => ({
  insightStore: new Map<string, ReadingInsightEntry>(),
}));

vi.mock('./db', () => ({
  saveReadingInsight: vi.fn((entry: ReadingInsightEntry) => {
    insightStore.set(`${entry.bookId}:${entry.date}`, { ...entry });
    return Promise.resolve();
  }),
  getReadingInsight: vi.fn((bookId: string, date: string) =>
    Promise.resolve(insightStore.get(`${bookId}:${date}`)),
  ),
  getReadingInsightsForBook: vi.fn((bookId: string) =>
    Promise.resolve([...insightStore.values()].filter((e) => e.bookId === bookId)),
  ),
}));

beforeEach(() => {
  insightStore.clear();
});

function dayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

// jsdom starts visible and focused, so constructing a timer and calling the
// public markLoaded() is enough to reach the active state. Visibility and
// focus transitions below are driven through real document/window events so
// the lifecycle under test is the same one production code runs.
function makeActiveTimer(bookId: string, href?: string, wordCount?: number): ReadingTimer {
  const timer = new ReadingTimer(bookId);
  timer.markLoaded();
  if (href !== undefined) timer.setChapter(href, wordCount);
  return timer;
}

describe('ReadingTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a timer instance', () => {
    const timer = new ReadingTimer('book-123');
    expect(timer).toBeDefined();
    timer.destroy();
  });

  it('persists two active minutes through the public lifecycle', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(2 * 60 * 1000);

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(2);
    timer.destroy();
  });

  it('counts a page read while active', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    timer.markPageRead();

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(1);
    expect(entry?.activePages).toBe(2);
    timer.destroy();
  });

  it('does not track time before markLoaded', async () => {
    const timer = new ReadingTimer('book-123');

    vi.advanceTimersByTime(61000);

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry).toBeUndefined();
    timer.destroy();
  });

  it('stops counting after the idle timeout fires', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(5 * 60 * 1000); // Become idle
    vi.advanceTimersByTime(5 * 60 * 1000); // Idle gap must not count

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(5);
    timer.destroy();
  });

  it('resumes on activity without charging the idle gap', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000); // One active minute
    vi.advanceTimersByTime(5 * 60 * 1000); // Reach the idle timeout
    vi.advanceTimersByTime(2 * 60 * 1000); // Idle gap must not count
    window.dispatchEvent(new MouseEvent('mousemove')); // Resume
    vi.advanceTimersByTime(60 * 1000); // One more active minute

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(6);
    timer.destroy();
  });

  it('pauses on blur', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000);
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(5 * 60 * 1000);

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(1);
    timer.destroy();
  });

  it('pauses while the tab is hidden and resumes when visible again', async () => {
    const original = document.visibilityState;
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000);
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(5 * 60 * 1000);
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(60 * 1000);

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(2);
    Object.defineProperty(document, 'visibilityState', {
      value: original,
      configurable: true,
    });
    timer.destroy();
  });

  it('repeated focus and load events never double count', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    timer.markLoaded();

    vi.advanceTimersByTime(2 * 60 * 1000);

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(2);
    timer.destroy();
  });

  it('a book switch never moves activity into the next book', async () => {
    const timerA = new ReadingTimer('book-a');
    timerA.markLoaded();
    vi.advanceTimersByTime(60 * 1000);
    await timerA.flush();
    timerA.destroy();

    const timerB = new ReadingTimer('book-b');
    timerB.markLoaded();
    vi.advanceTimersByTime(60 * 1000);
    await timerB.flush();
    timerB.destroy();

    const entryA = await getReadingInsight('book-a', dayKey());
    const entryB = await getReadingInsight('book-b', dayKey());
    expect(entryA?.activeMinutes).toBe(1);
    expect(entryB?.activeMinutes).toBe(1);
  });

  it('setChapter accumulates per-chapter minutes into the entry on flush', async () => {
    const timer = makeActiveTimer('book-123', 'ch1', 500);

    vi.advanceTimersByTime(2 * 60 * 1000); // 2 active minutes on ch1
    timer.setChapter('ch2', 300);
    vi.advanceTimersByTime(60 * 1000); // 1 active minute on ch2

    await timer.flush();
    timer.destroy();

    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.chapterMinutes).toEqual({ ch1: 2, ch2: 1 });
  });

  it('chapterMinutes merge across flushes (sum with existing)', async () => {
    const timer = makeActiveTimer('book-123', 'ch1', 500);

    vi.advanceTimersByTime(60 * 1000); // 1 min on ch1
    await timer.flush();

    // Same chapter again in a second session accumulates on top.
    vi.advanceTimersByTime(60 * 1000); // 1 more min on ch1
    await timer.flush();
    timer.destroy();

    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.chapterMinutes).toEqual({ ch1: 2 });
  });

  it('setChapter word counts are persisted into chapterWords', async () => {
    const timer = makeActiveTimer('book-123', 'ch1', 420);
    vi.advanceTimersByTime(60 * 1000);
    await timer.flush();
    timer.destroy();

    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.chapterWords).toEqual({ ch1: 420 });
  });

  it('destroy leaves no active timer counting further time', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000);
    timer.destroy();
    vi.advanceTimersByTime(5 * 60 * 1000);

    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activeMinutes).toBe(1);
  });

  it('a delayed write plus another page saves two pages', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    // Page 1 counted, then a flush whose storage write is held in flight.
    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    vi.mocked(saveReadingInsight).mockImplementationOnce((entry) =>
      saveGate.then(() => {
        insightStore.set(`${entry.bookId}:${entry.date}`, { ...entry });
      }),
    );

    const firstFlush = timer.flush();

    // Page 2 arrives while the first write is still pending.
    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    releaseSave();
    await firstFlush;
    await timer.flush();

    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activePages).toBe(2);
    timer.destroy();
  });

  it('a failed save merges its delta back so a retry saves it exactly once', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();

    vi.mocked(saveReadingInsight).mockRejectedValueOnce(new Error('storage failure'));
    await expect(timer.flush()).rejects.toThrow('storage failure');

    // The rejected flush must not have acknowledged its delta: the retry
    // flush saves the same page exactly once.
    await timer.flush();
    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activePages).toBe(1);
    timer.destroy();
  });

  it('concurrent flushes serialize and preserve totals', async () => {
    const timer = new ReadingTimer('book-123');
    timer.markLoaded();

    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    const first = timer.flush();
    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    await timer.flush();
    await first;

    const entry = await getReadingInsight('book-123', dayKey());
    expect(entry?.activePages).toBe(2);
    timer.destroy();
  });

  it('a chapter switch during a held write attributes totals to the right chapters', async () => {
    const timer = makeActiveTimer('book-123', 'ch1', 500);

    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    const first = timer.flush();
    timer.setChapter('ch2', 300);
    vi.advanceTimersByTime(60 * 1000);
    timer.markPageRead();
    await timer.flush();
    await first;

    const entry = await getReadingInsight('book-123', dayKey());
    // Totals must match wall-clock activity: one minute on ch1 and one on
    // ch2, even though the ch1 write was still in flight during the switch.
    expect(entry?.chapterMinutes).toEqual({ ch1: 1, ch2: 1 });
    expect(entry?.activeMinutes).toBe(2);
    expect(entry?.activePages).toBe(2);
    timer.destroy();
  });

  it('a book switch never moves activity into the next book', async () => {
    const timerA = new ReadingTimer('book-a');
    timerA.markLoaded();
    vi.advanceTimersByTime(60 * 1000);
    timerA.markPageRead();
    const flushA = timerA.flush();

    const timerB = new ReadingTimer('book-b');
    timerB.markLoaded();
    vi.advanceTimersByTime(60 * 1000);
    timerB.markPageRead();
    await timerB.flush();
    await flushA;

    const entryA = await getReadingInsight('book-a', dayKey());
    const entryB = await getReadingInsight('book-b', dayKey());
    expect(entryA?.activePages).toBe(1);
    expect(entryB?.activePages).toBe(1);
    timerA.destroy();
    timerB.destroy();
  });
});

describe('computeInsightSummary', () => {
  it('returns zero summary when no data', async () => {
    const summary = await computeInsightSummary('nonexistent-book', 50);
    expect(summary.totalActiveMinutes).toBe(0);
    expect(summary.estimatedMinutesRemaining).toBeNull();
    expect(summary.currentStreakDays).toBe(0);
    expect(summary.recentActivity).toEqual([]);
    expect(summary.chapterDurations).toEqual([]);
    expect(summary.readingSpeedWpm).toBeNull();
  });

  it('returns chapterDurations sorted desc and a reading-speed estimate', async () => {
    await saveReadingInsight({
      bookId: 'book-x',
      date: '2026-01-01',
      activeMinutes: 10,
      activePages: 2,
      lastUpdated: 0,
      chapterMinutes: { a: 3, b: 7 },
      chapterWords: { a: 40, b: 20 },
    });

    const summary = await computeInsightSummary('book-x', 50);
    expect(summary.chapterDurations).toEqual([
      { href: 'b', activeMinutes: 7 },
      { href: 'a', activeMinutes: 3 },
    ]);
    // (40 + 20) words / 10 minutes * 60 = 360 WPM
    expect(summary.readingSpeedWpm).toBe(360);
  });

  it('accumulates chapter minutes across multiple daily entries', async () => {
    await saveReadingInsight({
      bookId: 'book-y',
      date: '2026-01-01',
      activeMinutes: 5,
      activePages: 1,
      lastUpdated: 0,
      chapterMinutes: { a: 2, b: 1 },
    });
    await saveReadingInsight({
      bookId: 'book-y',
      date: '2026-01-02',
      activeMinutes: 4,
      activePages: 1,
      lastUpdated: 0,
      chapterMinutes: { b: 3 },
    });

    const summary = await computeInsightSummary('book-y', 50);
    expect(summary.chapterDurations).toEqual([
      { href: 'b', activeMinutes: 4 },
      { href: 'a', activeMinutes: 2 },
    ]);
  });

  it('returns null reading speed when no minutes but words exist', async () => {
    await saveReadingInsight({
      bookId: 'book-z',
      date: '2026-01-01',
      activeMinutes: 0,
      activePages: 0,
      lastUpdated: 0,
      chapterWords: { a: 100 },
    });

    const summary = await computeInsightSummary('book-z', 50);
    expect(summary.chapterDurations).toEqual([]);
    expect(summary.readingSpeedWpm).toBeNull();
  });

  it('returns null reading speed when words are missing but minutes exist', async () => {
    await saveReadingInsight({
      bookId: 'book-w',
      date: '2026-01-01',
      activeMinutes: 10,
      activePages: 1,
      lastUpdated: 0,
      chapterMinutes: { a: 8 },
    });

    const summary = await computeInsightSummary('book-w', 50);
    expect(summary.chapterDurations).toEqual([{ href: 'a', activeMinutes: 8 }]);
    expect(summary.readingSpeedWpm).toBeNull();
  });
});
