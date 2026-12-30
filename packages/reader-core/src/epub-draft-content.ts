import { parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';

type ChildNode = DefaultTreeAdapterMap['childNode'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];
type ElementNode = DefaultTreeAdapterMap['element'];
type TextNode = DefaultTreeAdapterMap['textNode'];

export function findChild(element: ElementNode | null, tag: string): ElementNode | null {
  return (
    element?.childNodes.find(
      (node): node is ElementNode => 'tagName' in node && node.tagName === tag,
    ) ?? null
  );
}
export function isTextNode(node: ChildNode): node is TextNode {
  return node.nodeName === '#text';
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

export function firstHeadingText(element: ElementNode): string | null {
  for (const child of element.childNodes) {
    if ('tagName' in child) {
      if (HEADING_TAGS.has(child.tagName.toLowerCase())) {
        return child.childNodes
          .filter(isTextNode)
          .map((node) => node.value)
          .join('')
          .trim();
      }
      const found = firstHeadingText(child);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Matches `chapter:<id>` or `chapter:<id>#<fragment>` internal cross-chapter refs. */
const CHAPTER_REF_PATTERN = /^chapter:([a-z0-9_-]{1,100})(#[^\s]*)?$/i;

/**
 * Parse a `chapter:` internal reference into its target chapter ID and optional
 * fragment. Returns null when the value is not a well-formed chapter ref.
 */
export function parseChapterRef(
  value: string,
): { chapterId: string; fragment: string | null } | null {
  const match = CHAPTER_REF_PATTERN.exec(value.trim());
  if (!match?.[1]) return null;
  const fragment = match[2] ? match[2].slice(1) : null;
  return { chapterId: match[1].toLowerCase(), fragment };
}

/** Build a `chapter:` internal reference from a chapter ID and optional fragment. */
export function buildChapterRef(chapterId: string, fragment: string | null): string {
  return fragment ? `chapter:${chapterId}#${fragment}` : `chapter:${chapterId}`;
}

export function isSafeHref(value: string): boolean {
  const candidate = value.trim();
  if (!candidate || candidate.startsWith('#')) return candidate.startsWith('#');
  if (candidate.startsWith('/') || candidate.startsWith('\\') || candidate.startsWith('//'))
    return false;
  // Internal cross-chapter reference (rewritten during EPUB import).
  if (candidate.startsWith('chapter:')) return CHAPTER_REF_PATTERN.test(candidate);
  const colon = candidate.indexOf(':');
  if (colon < 0) return true;
  const slash = candidate.indexOf('/');
  if (slash >= 0 && slash < colon) return true;
  return candidate.slice(0, colon).toLowerCase() === 'mailto';
}

export function truncateToCodePoints(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = '';
  for (const ch of value) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

export function truncateSafeFragment(value: string, limit: number): string {
  if (limit <= 0) return '';
  let prefixLength = Math.max(0, limit - Math.min(4096, Math.max(32, Math.floor(limit / 4))));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const serialized = serialize(parseFragment(truncateToCodePoints(value, prefixLength)));
    if (serialized.length <= limit) return serialized;
    prefixLength = Math.max(0, prefixLength - (serialized.length - limit) - 4096);
  }
  return '';
}

/** Remap sanitized image refs after asset storage, removing refs for skipped assets. */
export function remapImportedAssetReferences(
  contentHtml: string,
  candidateIdToStoredId: ReadonlyMap<string, string>,
): string {
  if (!contentHtml.includes('asset:')) return contentHtml;
  const fragment = parseFragment(contentHtml);
  const pending: ParentNode[] = [fragment];
  while (pending.length > 0) {
    const parent = pending.pop();
    if (!parent) continue;
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue;
      if (child.tagName.toLowerCase() === 'img') {
        const source = child.attrs.find((attribute) => attribute.name.toLowerCase() === 'src');
        if (source?.value.startsWith('asset:')) {
          const storedId = candidateIdToStoredId.get(source.value.slice('asset:'.length));
          if (storedId) source.value = `asset:${storedId}`;
          else child.attrs = child.attrs.filter((attribute) => attribute !== source);
        }
      }
      pending.push(child);
    }
  }
  return serialize(fragment);
}
