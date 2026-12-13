import { cacheGlossary, getCachedGlossary, type GlossaryCache } from './db';
import { fetchGlossary, type GlossaryTerm } from '../api/creator';
import { useAuthStore } from '@/stores/auth';
import { normalizeTitleKey } from '@do-epub-studio/shared';

const GLOSSARY_CACHE_TTL = 24 * 60 * 60 * 1000;
const MAX_GLOSSARY_TERMS = 200;

export type { GlossaryTerm };

/**
 * Reader glossary lookup with the offline triad used by `permissions.ts`:
 * fresh IDB cache → network fetch (re-caching on success) → stale IDB cache →
 * empty list. Creator-verified terms only, so a stale cache degrades the
 * glossary but never invents entries.
 */
export async function fetchGlossaryTerms(bookId: string): Promise<GlossaryTerm[]> {
  const cached = await getCachedGlossary(bookId);
  const now = Date.now();

  if (cached && cached.expiresAt > now) {
    return cached.terms;
  }

  try {
    const sessionToken = useAuthStore.getState().sessionToken;
    if (!sessionToken) throw new Error('Session expired');
    const terms = await fetchGlossary(bookId, sessionToken);
    const bounded = terms.slice(0, MAX_GLOSSARY_TERMS);
    const cache: GlossaryCache = {
      bookId,
      terms: bounded,
      cachedAt: now,
      expiresAt: now + GLOSSARY_CACHE_TTL,
    };
    await cacheGlossary(cache);
    return bounded;
  } catch {
    // Network error - fall through to the stale cache, then empty.
  }

  if (cached) {
    return cached.terms;
  }
  return [];
}

/**
 * Exact-title lookup over a term list. Titles are matched on their normalized
 * key (NFC + locale-independent lowercase — the same semantics as the Worker
 * glossary route's `title_normalized`), so Unicode titles match regardless of
 * composed/decomposed accents; returns the first matching verified term.
 */
export function matchGlossaryTerm(
  terms: GlossaryTerm[],
  selectedText: string,
): GlossaryTerm | null {
  const wanted = normalizeTitleKey(selectedText.trim());
  if (!wanted || wanted.length > 120) return null;
  for (const term of terms) {
    if (normalizeTitleKey(term.title) === wanted) return term;
  }
  return null;
}
