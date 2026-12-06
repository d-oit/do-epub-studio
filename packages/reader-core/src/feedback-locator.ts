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
import { findExactMatch, findFuzzyMatch } from './feedback-locator-matching';
import type { FeedbackAnchor, ResolvedFeedbackTarget } from './feedback-locator-types';
export type { FeedbackAnchor, ResolvedFeedbackTarget } from './feedback-locator-types';

type TextNode = DefaultTreeAdapterMap['textNode'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];
type ElementNode = DefaultTreeAdapterMap['element'];

interface TextSegment {
  start: number;
  end: number;
  node: TextNode;
}

function isTextNode(node: DefaultTreeAdapterMap['childNode']): node is TextNode {
  return node.nodeName === '#text';
}

function isElementNode(node: DefaultTreeAdapterMap['childNode']): node is ElementNode {
  return 'tagName' in node;
}

function collectTextSegments(parent: ParentNode, offset: number, out: TextSegment[]): number {
  const stack: { nodes: readonly DefaultTreeAdapterMap['childNode'][]; index: number }[] = [
    { nodes: parent.childNodes, index: 0 },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (!frame) break;
    if (frame.index >= frame.nodes.length) {
      stack.pop();
      continue;
    }
    const child = frame.nodes[frame.index];
    frame.index += 1;
    if (!child) continue;
    if (isTextNode(child)) {
      out.push({ start: offset, end: offset + child.value.length, node: child });
      offset += child.value.length;
    } else if (isElementNode(child)) {
      stack.push({ nodes: child.childNodes, index: 0 });
    }
  }
  return offset;
}

function buildPlainText(html: string): {
  fragment: ParentNode;
  plain: string;
  segments: TextSegment[];
} {
  const fragment = parseFragment(html);
  const segments: TextSegment[] = [];
  collectTextSegments(fragment, 0, segments);
  let plain = '';
  for (const segment of segments) plain += segment.node.value;
  return { fragment, plain, segments };
}

interface CfiPoint {
  steps: number[];
  textOffset: number;
}

function parseCfiPoint(cfi: string | undefined): CfiPoint | null {
  const prefix = 'epubcfi(';
  if (!cfi?.startsWith(prefix) || !cfi.endsWith(')')) return null;
  const inner = cfi.slice(prefix.length, -1);
  const bang = inner.indexOf('!');
  if (bang < 0) return null;
  let path = inner.slice(bang + 1);
  const range = path.indexOf(',');
  if (range >= 0) path = path.slice(0, range);
  const steps: number[] = [];
  let index = 0;
  let textOffset: number | null = null;
  while (index < path.length) {
    if (path[index] !== '/') return null;
    index += 1;
    const start = index;
    let value = 0;
    while (index < path.length) {
      const code = path.charCodeAt(index);
      if (code < 0x30 || code > 0x39) break;
      value = value * 10 + code - 0x30;
      if (!Number.isSafeInteger(value)) return null;
      index += 1;
    }
    if (index === start) return null;
    steps.push(value);
    if (path[index] === '[') {
      index += 1;
      let closed = false;
      while (index < path.length) {
        if (path[index] === '^') {
          index += 2;
        } else if (path[index] === ']') {
          index += 1;
          closed = true;
          break;
        } else {
          index += 1;
        }
      }
      if (!closed) return null;
    }
    if (path[index] === ':') {
      index += 1;
      const offsetStart = index;
      let offset = 0;
      while (index < path.length) {
        const code = path.charCodeAt(index);
        if (code < 0x30 || code > 0x39) break;
        offset = offset * 10 + code - 0x30;
        if (!Number.isSafeInteger(offset)) return null;
        index += 1;
      }
      if (index === offsetStart) return null;
      textOffset = offset;
      break;
    }
    if (index < path.length && path[index] !== '/') return null;
  }
  if (steps.length < 2 || textOffset === null) return null;
  return { steps, textOffset };
}

function cfiTextNode(fragment: ParentNode, steps: readonly number[]): TextNode | null {
  let parent = fragment;
  const firstStep = steps[0] === 4 ? 1 : 0;
  for (let index = firstStep; index < steps.length - 1; index += 1) {
    const step = steps[index];
    if (step === undefined || step < 2 || step % 2 !== 0) return null;
    const targetOrdinal = step / 2;
    let ordinal = 0;
    let found: ElementNode | null = null;
    for (const child of parent.childNodes) {
      if (!isElementNode(child)) continue;
      ordinal += 1;
      if (ordinal === targetOrdinal) {
        found = child;
        break;
      }
    }
    if (!found) return null;
    parent = found;
  }
  const textStep = steps[steps.length - 1];
  if (textStep === undefined || textStep < 1 || textStep % 2 !== 1) return null;
  const targetOrdinal = (textStep + 1) / 2;
  let ordinal = 0;
  for (const child of parent.childNodes) {
    if (!isTextNode(child)) continue;
    ordinal += 1;
    if (ordinal === targetOrdinal) return child;
  }
  return null;
}

function resolveCfiTextOffset(
  parsed: { fragment: ParentNode; segments: TextSegment[] },
  cfi: string | undefined,
): number | null {
  const point = parseCfiPoint(cfi);
  if (!point) return null;
  const node = cfiTextNode(parsed.fragment, point.steps);
  if (!node || point.textOffset > node.value.length) return null;
  const segment = parsed.segments.find((candidate) => candidate.node === node);
  return segment ? segment.start + point.textOffset : null;
}

/**
 * Resolve a feedback anchor against a chapter's sanitized contentHtml.
 *
 * Quote text is always the only replacement range. CFI and exact prefix /
 * suffix context disambiguate duplicate quotes; neither is included in the
 * edit. Ambiguous matches are unresolved rather than selecting the first.
 */
export function resolveFeedbackTarget(
  chapterHtml: string,
  anchor: FeedbackAnchor,
): ResolvedFeedbackTarget {
  const parsed = buildPlainText(chapterHtml);
  const { plain } = parsed;
  const selected = anchor.selectedText;
  if (!selected.trim() || !plain.trim()) return { status: 'unresolvable' };

  const cfiOffset = resolveCfiTextOffset(parsed, anchor.cfi);
  const exact = findExactMatch(plain, selected, anchor, cfiOffset);
  if (exact?.kind === 'match') {
    return {
      status: 'exact',
      start: exact.start,
      end: exact.end,
      matchText: plain.slice(exact.start, exact.end),
    };
  }
  if (exact?.kind === 'ambiguous') return { status: 'unresolvable' };

  const fuzzy = findFuzzyMatch(plain, selected, anchor, cfiOffset);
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
