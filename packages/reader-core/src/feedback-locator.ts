/**
 * ADR-006 fallback matching of a feedback anchor against a chapter's
 * sanitized content (issue #1544 Part A).
 *
 * Both functions operate on the chapter contentHtml produced by the
 * epub-to-draft converter (a body fragment). Text is extracted with a parse5
 * walk — never regex over HTML — so offsets are plain-text offsets; the
 * suggestion splice preserves the surrounding tree verbatim.
 */
import { parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';

type TextNode = DefaultTreeAdapterMap['textNode'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];
type ElementNode = DefaultTreeAdapterMap['element'];

export interface FeedbackAnchor {
  /** Selected text, 1-5000 chars (validated by the caller). */
  selectedText: string;
  prefix?: string;
  suffix?: string;
  cfi?: string;
}

export type ResolvedFeedbackTarget =
  | {
      status: 'exact' | 'fuzzy' | 'chapter-fallback';
      /** Plain-text offsets into the chapter content. */
      start: number;
      end: number;
      matchText: string;
    }
  | { status: 'unresolvable' };

interface TextSegment {
  start: number;
  end: number;
  node: TextNode;
}

const MAX_FUZZY_PATTERN = 2000;
const MAX_FUZZY_EDITS = 2;
const MAX_FUZZY_ATTEMPTS = 4096;

function isTextNode(node: DefaultTreeAdapterMap['childNode']): node is TextNode {
  return node.nodeName === '#text';
}

function isElementNode(node: DefaultTreeAdapterMap['childNode']): node is ElementNode {
  return 'tagName' in node;
}

function collectTextSegments(parent: ParentNode, offset: number, out: TextSegment[]): number {
  for (const child of parent.childNodes) {
    if (isTextNode(child)) {
      out.push({ start: offset, end: offset + child.value.length, node: child });
      offset += child.value.length;
    } else if (isElementNode(child)) {
      offset = collectTextSegments(child, offset, out);
    }
  }
  return offset;
}

function buildPlainText(html: string): { plain: string; segments: TextSegment[] } {
  const fragment = parseFragment(html);
  const segments: TextSegment[] = [];
  collectTextSegments(fragment, 0, segments);
  let plain = '';
  for (const segment of segments) plain += segment.node.value;
  return { plain, segments };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Levenshtein distance capped at `max`; returns null when above it. */
function levenshteinLimited(a: string, b: string, max: number): number | null {
  if (Math.abs(a.length - b.length) > max) return null;
  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const value = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      cur[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return null;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  const distance = prev[b.length] ?? 0;
  return distance <= max ? distance : null;
}

interface FuzzyMatch {
  start: number;
  end: number;
  distance: number;
}

/** Best window of `text` within `maxEdits` of `pattern` (or null). */
function findFuzzyMatch(text: string, pattern: string, maxEdits: number): FuzzyMatch | null {
  const textLength = text.length;
  const patternLength = pattern.length;
  if (patternLength === 0) return null;
  const firstChar = pattern.charCodeAt(0);
  const starts: number[] = [0];
  let attempts = 0;
  for (let i = 0; i < textLength && attempts < MAX_FUZZY_ATTEMPTS; i++) {
    if (text.charCodeAt(i) === firstChar) {
      starts.push(i);
      attempts++;
    }
  }
  const minLength = Math.max(1, patternLength - maxEdits);
  const maxLength = patternLength + maxEdits;
  let best: FuzzyMatch | null = null;
  for (const start of starts) {
    for (let windowLength = minLength; windowLength <= maxLength; windowLength++) {
      const end = start + windowLength;
      if (end > textLength) break;
      const distance = levenshteinLimited(pattern, text.slice(start, end), maxEdits);
      if (distance === null) continue;
      const isBetter =
        best === null ||
        distance < best.distance ||
        (distance === best.distance && windowLength < best.end - best.start) ||
        (distance === best.distance &&
          windowLength === best.end - best.start &&
          start < best.start);
      if (isBetter) {
        best = { start, end, distance };
      }
    }
  }
  return best;
}

function findOccurrences(plain: string, selected: string): number[] {
  const occurrences: number[] = [];
  let index = plain.indexOf(selected);
  while (index !== -1) {
    occurrences.push(index);
    index = plain.indexOf(selected, index + 1);
  }
  return occurrences;
}

function contextScore(
  plain: string,
  position: number,
  selected: string,
  anchor: FeedbackAnchor,
): number {
  let score = 0;
  if (anchor.prefix) {
    score +=
      position >= anchor.prefix.length &&
      plain.slice(position - anchor.prefix.length, position) === anchor.prefix
        ? 2
        : 1;
  }
  if (anchor.suffix) {
    const after = position + selected.length;
    score +=
      after + anchor.suffix.length <= plain.length &&
      plain.slice(after, after + anchor.suffix.length) === anchor.suffix
        ? 2
        : 1;
  }
  return score;
}

/**
 * Resolve a feedback anchor against a chapter's sanitized contentHtml.
 *
 * Exact text wins; prefix/suffix context disambiguates duplicate matches and
 * extends the matched span when the context is directly adjacent. When no
 * exact match exists, a Levenshtein match under 3 edits is accepted (pattern
 * capped at 2000 chars). Otherwise the anchor falls back to the whole chapter;
 * an empty selection or empty chapter is unresolvable.
 */
export function resolveFeedbackTarget(
  chapterHtml: string,
  anchor: FeedbackAnchor,
): ResolvedFeedbackTarget {
  const { plain } = buildPlainText(chapterHtml);
  const selected = anchor.selectedText;
  if (!selected.trim() || !plain.trim()) {
    return { status: 'unresolvable' };
  }

  const occurrences = findOccurrences(plain, selected);
  if (occurrences.length > 0) {
    let bestPosition = occurrences[0] ?? 0;
    let bestScore = -1;
    for (const position of occurrences) {
      const score = contextScore(plain, position, selected, anchor);
      if (score > bestScore) {
        bestScore = score;
        bestPosition = position;
      }
    }
    let start = bestPosition;
    let end = bestPosition + selected.length;
    if (
      anchor.prefix &&
      start >= anchor.prefix.length &&
      plain.slice(start - anchor.prefix.length, start) === anchor.prefix
    ) {
      start -= anchor.prefix.length;
    }
    if (
      anchor.suffix &&
      end + anchor.suffix.length <= plain.length &&
      plain.slice(end, end + anchor.suffix.length) === anchor.suffix
    ) {
      end += anchor.suffix.length;
    }
    return { status: 'exact', start, end, matchText: plain.slice(start, end) };
  }

  const pattern =
    selected.length > MAX_FUZZY_PATTERN ? selected.slice(0, MAX_FUZZY_PATTERN) : selected;
  const fuzzy = findFuzzyMatch(plain, pattern, MAX_FUZZY_EDITS);
  if (fuzzy) {
    return {
      status: 'fuzzy',
      start: fuzzy.start,
      end: fuzzy.end,
      matchText: plain.slice(fuzzy.start, fuzzy.end),
    };
  }

  return { status: 'chapter-fallback', start: 0, end: plain.length, matchText: plain };
}

// ---------------------------------------------------------------------------
// Suggestion application
// ---------------------------------------------------------------------------

function insertAfter(node: TextNode, nodes: Array<DefaultTreeAdapterMap['childNode']>): void {
  const parent = node.parentNode;
  if (!parent) return;
  const index = parent.childNodes.indexOf(node);
  if (index < 0) return;
  for (const inserted of nodes) {
    inserted.parentNode = parent;
  }
  parent.childNodes.splice(index + 1, 0, ...nodes);
}

function removeNode(node: DefaultTreeAdapterMap['childNode']): void {
  const parent = node.parentNode;
  if (!parent) return;
  const index = parent.childNodes.indexOf(node);
  if (index >= 0) parent.childNodes.splice(index, 1);
}

/** Remove elements on the edited path that became empty (e.g. `<em></em>`). */
function pruneEmptyAncestors(nodes: TextNode[], root: ParentNode): void {
  const seen = new Set<ElementNode>();
  for (const node of nodes) {
    let current: ElementNode | null = node.parentNode as ElementNode | null;
    while (current && current !== root && !seen.has(current)) {
      seen.add(current);
      if (current.childNodes.length === 0) {
        removeNode(current);
      }
      current = current.parentNode as ElementNode | null;
    }
  }
}

/**
 * Replace the resolved plain-text range `target` in `chapterHtml` with
 * `replacementHtml`, preserving all surrounding markup verbatim. Returns the
 * original HTML unchanged when the target is out of bounds.
 */
export function applySuggestion(
  chapterHtml: string,
  target: { start: number; end: number },
  replacementHtml: string,
): string {
  const fragment = parseFragment(chapterHtml);
  const segments: TextSegment[] = [];
  collectTextSegments(fragment, 0, segments);
  if (segments.length === 0) return chapterHtml;
  const lastSegmentIndex = segments.length - 1;
  const total = segments[lastSegmentIndex]?.end ?? 0;
  if (target.start < 0 || target.end > total || target.start >= target.end) {
    return chapterHtml;
  }

  let first = -1;
  let last = -1;
  let firstSegment: TextSegment | undefined;
  let lastSegment: TextSegment | undefined;
  for (const [index, segment] of segments.entries()) {
    if (first === -1 && segment.end > target.start) {
      first = index;
      firstSegment = segment;
    }
    if (segment.start < target.end) {
      last = index;
      lastSegment = segment;
    }
  }
  if (first === -1 || last === -1 || !firstSegment || !lastSegment) {
    return chapterHtml;
  }

  const replacementNodes = [...parseFragment(replacementHtml).childNodes];
  if (first === last) {
    const node = firstSegment.node;
    const before = node.value.slice(0, target.start - firstSegment.start);
    const after = node.value.slice(target.end - firstSegment.start);
    node.value = before;
    const tail = after ? [...parseFragment(after).childNodes] : [];
    insertAfter(node, [...replacementNodes, ...tail]);
  } else {
    firstSegment.node.value = firstSegment.node.value.slice(0, target.start - firstSegment.start);
    lastSegment.node.value = lastSegment.node.value.slice(target.end - lastSegment.start);
    for (const segment of segments.slice(first + 1, last)) {
      removeNode(segment.node);
    }
    insertAfter(firstSegment.node, replacementNodes);
    const touched = [firstSegment.node, lastSegment.node];
    pruneEmptyAncestors(touched, fragment);
  }

  return serialize(fragment);
}
