import type { FeedbackAnchor } from './feedback-locator-types';

const MAX_FUZZY_PATTERN = 2000;
const MAX_FUZZY_EDITS = 2;
const MAX_FUZZY_ANCHOR_HITS = 64;
const MAX_FUZZY_CANDIDATES = 256;

interface FuzzyMatch {
  start: number;
  end: number;
  distance: number;
  contextScore: number;
  cfiMatch: boolean;
  prefixMatches: number;
}

/** Levenshtein distance capped at `max`; returns null when above it. */
function levenshteinLimited(a: string, b: string, max: number): number | null {
  if (Math.abs(a.length - b.length) > max) return null;
  const unreachable = max + 1;
  let previous = new Uint16Array(b.length + 1);
  let current = new Uint16Array(b.length + 1);
  previous.fill(unreachable);
  for (let j = 0; j <= Math.min(b.length, max); j += 1) previous[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    const start = Math.max(1, i - max);
    const end = Math.min(b.length, i + max);
    current[0] = i <= max ? i : unreachable;
    if (start > 1) current[start - 1] = unreachable;
    let rowMin = current[0] ?? unreachable;
    for (let j = start; j <= end; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const value = Math.min(
        (previous[j] ?? unreachable) + 1,
        (current[j - 1] ?? unreachable) + 1,
        (previous[j - 1] ?? unreachable) + cost,
      );
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    current[end + 1] = unreachable;
    if (rowMin > max) return null;
    const swap = previous;
    previous = current;
    current = swap;
  }
  const distance = previous[b.length] ?? unreachable;
  return distance <= max ? distance : null;
}

function addFuzzyStarts(
  starts: Set<number>,
  text: string,
  pattern: string,
  anchorOffset: number,
  cfiOffset: number | null,
): void {
  const needleLength = Math.min(12, Math.max(3, Math.floor(pattern.length / 3)));
  if (needleLength > pattern.length || starts.size >= MAX_FUZZY_CANDIDATES) return;
  const needle = pattern.slice(anchorOffset, anchorOffset + needleLength);
  let position = text.indexOf(needle);
  let hits = 0;
  while (position >= 0 && hits < MAX_FUZZY_ANCHOR_HITS && starts.size < MAX_FUZZY_CANDIDATES) {
    for (let delta = -MAX_FUZZY_EDITS; delta <= MAX_FUZZY_EDITS; delta += 1) {
      const start = position - anchorOffset + delta;
      if (start >= 0 && start < text.length) starts.add(start);
    }
    if (cfiOffset !== null) {
      for (let delta = -MAX_FUZZY_EDITS; delta <= MAX_FUZZY_EDITS; delta += 1) {
        const start = cfiOffset + delta;
        if (start >= 0 && start < text.length) starts.add(start);
      }
    }
    hits += 1;
    position = text.indexOf(needle, position + 1);
  }
}

/** Find a unique, bounded fuzzy candidate; ties remain unresolved. */
export function findFuzzyMatch(
  text: string,
  pattern: string,
  anchor: FeedbackAnchor,
  cfiOffset: number | null,
): FuzzyMatch | null {
  if (pattern.length < 4 || pattern.length > MAX_FUZZY_PATTERN) return null;
  const starts = new Set<number>();
  if (cfiOffset !== null) {
    for (let delta = -MAX_FUZZY_EDITS; delta <= MAX_FUZZY_EDITS; delta += 1) {
      const start = cfiOffset + delta;
      if (start >= 0 && start < text.length) starts.add(start);
    }
  }
  const anchorLength = Math.min(12, Math.floor(pattern.length / 3));
  const lastOffset = pattern.length - anchorLength;
  addFuzzyStarts(starts, text, pattern, 0, cfiOffset);
  addFuzzyStarts(starts, text, pattern, Math.floor(lastOffset / 2), cfiOffset);
  addFuzzyStarts(starts, text, pattern, lastOffset, cfiOffset);

  let best: FuzzyMatch | null = null;
  let ambiguous = false;
  for (const start of starts) {
    for (
      let windowLength = Math.max(1, pattern.length - MAX_FUZZY_EDITS);
      windowLength <= pattern.length + MAX_FUZZY_EDITS;
      windowLength += 1
    ) {
      const end = start + windowLength;
      if (end > text.length) break;
      const candidate = text.slice(start, end);
      const distance = levenshteinLimited(pattern, candidate, MAX_FUZZY_EDITS);
      if (distance === null) continue;
      let prefixMatches = 0;
      while (
        prefixMatches < pattern.length &&
        prefixMatches < candidate.length &&
        pattern.charCodeAt(prefixMatches) === candidate.charCodeAt(prefixMatches)
      ) {
        prefixMatches += 1;
      }
      const match: FuzzyMatch = {
        start,
        end,
        distance,
        contextScore: contextScore(text, start, candidate, anchor),
        cfiMatch: cfiOffset !== null && start === cfiOffset,
        prefixMatches,
      };
      const lengthDelta = Math.abs(windowLength - pattern.length);
      const bestLengthDelta = best ? Math.abs(best.end - best.start - pattern.length) : Infinity;
      const isBetter =
        best === null ||
        match.distance < best.distance ||
        (match.distance === best.distance &&
          (match.contextScore > best.contextScore ||
            (match.contextScore === best.contextScore &&
              ((match.cfiMatch && !best.cfiMatch) ||
                (match.cfiMatch === best.cfiMatch &&
                  (match.prefixMatches > best.prefixMatches ||
                    (match.prefixMatches === best.prefixMatches &&
                      lengthDelta < bestLengthDelta)))))));
      const isSamePriority =
        best !== null &&
        match.distance === best.distance &&
        match.contextScore === best.contextScore &&
        match.cfiMatch === best.cfiMatch &&
        match.prefixMatches === best.prefixMatches &&
        lengthDelta === bestLengthDelta;
      if (isBetter) {
        best = match;
        ambiguous = false;
      } else if (isSamePriority && best && (match.start !== best.start || match.end !== best.end)) {
        ambiguous = true;
      }
    }
  }
  return ambiguous ? null : best;
}

function contextScore(
  plain: string,
  position: number,
  selected: string,
  anchor: FeedbackAnchor,
): number {
  let score = 0;
  if (
    anchor.prefix &&
    position >= anchor.prefix.length &&
    plain.slice(position - anchor.prefix.length, position) === anchor.prefix
  ) {
    score += 1;
  }
  const after = position + selected.length;
  if (
    anchor.suffix &&
    after + anchor.suffix.length <= plain.length &&
    plain.slice(after, after + anchor.suffix.length) === anchor.suffix
  ) {
    score += 1;
  }
  return score;
}

type ExactMatchResult = { kind: 'match'; start: number; end: number } | { kind: 'ambiguous' };

export function findExactMatch(
  plain: string,
  selected: string,
  anchor: FeedbackAnchor,
  cfiOffset: number | null,
): ExactMatchResult | null {
  let position = plain.indexOf(selected);
  if (position < 0) return null;
  let bestPosition = position;
  let bestScore = -1;
  let bestCount = 0;
  while (position >= 0) {
    if (cfiOffset === position)
      return { kind: 'match', start: position, end: position + selected.length };
    const score = contextScore(plain, position, selected, anchor);
    if (score > bestScore) {
      bestPosition = position;
      bestScore = score;
      bestCount = 1;
    } else if (score === bestScore) {
      bestCount += 1;
    }
    position = plain.indexOf(selected, position + 1);
  }
  if (bestCount !== 1) return { kind: 'ambiguous' };
  return { kind: 'match', start: bestPosition, end: bestPosition + selected.length };
}
