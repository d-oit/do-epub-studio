import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

const { cacheStore } = vi.hoisted(() => ({
  cacheStore: new Map<string, unknown>(),
}));

vi.mock('./db', () => ({
  cacheGlossary: vi.fn((cache: unknown) => {
    const entry = cache as { bookId: string };
    cacheStore.set(entry.bookId, entry);
    return Promise.resolve();
  }),
  getCachedGlossary: vi.fn((bookId: string) =>
    Promise.resolve(cacheStore.get(bookId) as undefined | Record<string, unknown>),
  ),
}));

const { fetchGlossary } = vi.hoisted(() => ({
  fetchGlossary: vi.fn(),
}));

vi.mock('../api/creator', () => ({
  fetchGlossary,
}));

const { useAuthStore } = vi.hoisted(() => ({
  useAuthStore: {
    getState: vi.fn((): { sessionToken: string | null } => ({ sessionToken: 'token-1' })),
  },
}));

vi.mock('@/stores/auth', () => ({ useAuthStore }));

import { fetchGlossaryTerms, matchGlossaryTerm, type GlossaryTerm } from './glossary';

const TERM: GlossaryTerm = {
  id: 'g1',
  title: 'Warp threshold',
  content: 'The minimum field gradient.',
  attribution: 'Creator',
  updatedAt: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  cacheStore.clear();
  fetchGlossary.mockReset();
  (useAuthStore.getState as Mock).mockReturnValue({ sessionToken: 'token-1' });
});

describe('fetchGlossaryTerms (fetch → IDB → fallback triad)', () => {
  it('returns a fresh cache without a network call', async () => {
    cacheStore.set('b1', {
      bookId: 'b1',
      terms: [TERM],
      cachedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    });

    const terms = await fetchGlossaryTerms('b1');
    expect(terms).toHaveLength(1);
    expect(fetchGlossary).not.toHaveBeenCalled();
  });

  it('fetches, caches, and returns terms on cache miss', async () => {
    fetchGlossary.mockResolvedValue([TERM]);

    const terms = await fetchGlossaryTerms('b1');
    expect(terms).toHaveLength(1);
    expect(fetchGlossary).toHaveBeenCalledWith('b1', 'token-1');
    const cached = cacheStore.get('b1') as { terms: GlossaryTerm[]; expiresAt: number };
    expect(cached.terms).toHaveLength(1);
    expect(cached.expiresAt).toBeGreaterThan(Date.now());
  });

  it('falls back to a stale cache when the fetch fails', async () => {
    cacheStore.set('b1', {
      bookId: 'b1',
      terms: [TERM],
      cachedAt: Date.now() - 48 * 60 * 60 * 1000,
      expiresAt: Date.now() - 24 * 60 * 60 * 1000,
    });
    fetchGlossary.mockRejectedValue(new Error('offline'));

    const terms = await fetchGlossaryTerms('b1');
    expect(terms).toHaveLength(1);
  });

  it('returns empty when there is no cache and the fetch fails', async () => {
    fetchGlossary.mockRejectedValue(new Error('offline'));

    const terms = await fetchGlossaryTerms('b1');
    expect(terms).toEqual([]);
  });

  it('returns empty without a session token and no fresh cache', async () => {
    (useAuthStore.getState as Mock).mockReturnValue({ sessionToken: null });

    const terms = await fetchGlossaryTerms('b1');
    expect(terms).toEqual([]);
    expect(fetchGlossary).not.toHaveBeenCalled();
  });
});

describe('matchGlossaryTerm', () => {
  it('matches a term title case-insensitively after trimming', () => {
    expect(matchGlossaryTerm([TERM], '  warp THRESHOLD ')).toEqual(TERM);
  });

  it('returns null for empty, over-long, or unmatched selections', () => {
    expect(matchGlossaryTerm([TERM], '   ')).toBeNull();
    expect(matchGlossaryTerm([TERM], 'x'.repeat(121))).toBeNull();
    expect(matchGlossaryTerm([TERM], 'unrelated')).toBeNull();
    expect(matchGlossaryTerm([{ ...TERM, title: null }], 'warp threshold')).toBeNull();
  });

  it('matches Unicode titles case-insensitively across NFC/NFD forms', () => {
    const german: GlossaryTerm = { ...TERM, id: 'g2', title: 'Überblick' };
    const french: GlossaryTerm = { ...TERM, id: 'g3', title: 'École' };

    expect(matchGlossaryTerm([german], 'überblick')).toEqual(german);
    expect(matchGlossaryTerm([german], 'ÜBERBLICK')).toEqual(german);
    expect(matchGlossaryTerm([french], 'école')).toEqual(french);
    expect(matchGlossaryTerm([german], 'u\u0308berblick')).toEqual(german);
  });

  it('keeps distinct accented titles distinct', () => {
    const accented: GlossaryTerm = { ...TERM, id: 'g4', title: 'École' };
    const plain: GlossaryTerm = { ...TERM, id: 'g5', title: 'Ecole' };

    expect(matchGlossaryTerm([accented, plain], 'ecole')).toEqual(plain);
    expect(matchGlossaryTerm([accented, plain], 'école')).toEqual(accented);
  });
});
