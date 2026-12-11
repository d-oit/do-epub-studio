/**
 * EPUB → AuthorPublication draft conversion (issue #1544 Part A).
 * Worker-safe: no DOM Document/DOMPurify — parse5 for HTML, saxes/fflate IO
 * in `epub-draft-io`. Input bytes MUST already have passed
 * {@link validateArchive}; hostile archives are rejected at that boundary.
 */
import { parse, serialize, type DefaultTreeAdapterMap } from 'parse5';
import {
  AuthorPublicationSchema,
  MAX_AUTHOR_IMAGE_BYTES,
  MAX_AUTHOR_STYLESHEET_BYTES,
  MAX_AUTHOR_ASSETS_TOTAL_BYTES,
  MAX_AUTHOR_ASSET_COUNT,
  type AuthorPublication,
  type ChapterDraft,
} from '@do-epub-studio/shared';
import {
  EPUB_ADD_ATTR,
  DROP_CONTENT_TAGS,
  EXTRA_SAFE_ATTRS,
  isEpubAllowedTag,
  isForbiddenEventAttr,
} from './sanitizer-allowlists';
import {
  allocateChapterId,
  normalizeArchivePath,
  parseContainerPath,
  parseOpf,
  readZipEntries,
  sha256Hex,
  uniqueName,
  type OpfData,
} from './epub-draft-io';

type ChildNode = DefaultTreeAdapterMap['childNode'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];
type ElementNode = DefaultTreeAdapterMap['element'];

const DEFAULT_CHAPTER_LIMIT = 500_000;

export type EligibleMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'text/css';

const ELIGIBLE_MEDIA_TYPES = new Set<string>(['image/jpeg', 'image/png', 'image/gif', 'text/css']);
const NON_ELIGIBLE_MEDIA_PREFIXES = ['image/', 'font/', 'audio/', 'video/'];

/** A media candidate waiting for the worker slice to assign its final id. */
export interface AssetCandidate {
  id: string;
  name: string;
  mediaType: EligibleMediaType;
  sha256: string;
  bytes: Uint8Array;
  sizeBytes: number;
}

export interface EpubToDraftOptions {
  chapterContentLimit?: number;
}

export interface EpubToDraftResult {
  publication: AuthorPublication;
  assets: AssetCandidate[];
  warnings: string[];
  assetReferencesUnresolved: number;
}

function findChild(element: ElementNode | null, tag: string): ElementNode | null {
  return (
    element?.childNodes.find(
      (node): node is ElementNode => 'tagName' in node && node.tagName === tag,
    ) ?? null
  );
}

const ALLOWED_ATTRS = new Set<string>([...EPUB_ADD_ATTR, ...EXTRA_SAFE_ATTRS]);
const DROP_CONTENT_SET = new Set<string>(DROP_CONTENT_TAGS);

function isSafeUriValue(value: string): boolean {
  const v = value.trim();
  if (!v || v.startsWith('#') || v.startsWith('/') || v.startsWith('./') || v.startsWith('../')) {
    return true;
  }
  const colon = v.indexOf(':');
  if (colon <= 0) return true;
  const scheme = v.slice(0, colon).toLowerCase();
  return scheme === 'http' || scheme === 'https' || scheme === 'mailto';
}

const REF_ATTRIBUTES = new Set(['href', 'src', 'xlink:href']);

/** Walk and sanitize a node's children in place; also collects ref values. */
function sanitizeChildren(parent: ParentNode, refs: string[]): void {
  const output: ChildNode[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeName === '#text') {
      output.push(child);
      continue;
    }
    if ('tagName' in child) {
      const tag = child.tagName.toLowerCase();
      if (!isEpubAllowedTag(tag)) {
        if (DROP_CONTENT_SET.has(tag)) continue;
        sanitizeChildren(child, refs);
        output.push(...child.childNodes);
        continue;
      }
      child.attrs = child.attrs.filter((attr) => {
        const name = attr.name.toLowerCase();
        if (isForbiddenEventAttr(name)) return false;
        if (!ALLOWED_ATTRS.has(name)) return false;
        return !REF_ATTRIBUTES.has(name) || isSafeUriValue(attr.value);
      });
      for (const attr of child.attrs) {
        if (REF_ATTRIBUTES.has(attr.name.toLowerCase()) && isSafeUriValue(attr.value)) {
          refs.push(attr.value);
        }
      }
      sanitizeChildren(child, refs);
      output.push(child);
      continue;
    }
    output.push(child);
  }
  parent.childNodes = output;
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function isTextNode(node: ChildNode): node is DefaultTreeAdapterMap['textNode'] {
  return node.nodeName === '#text';
}

function firstHeadingText(element: ElementNode): string | null {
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

function truncateToCodePoints(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = '';
  for (const ch of value) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

interface ParsedChapter {
  title: string;
  contentHtml: string;
  refs: string[];
  baseDir: string;
  truncated: boolean;
}

function parseChapterXhtml(html: string, limit: number, baseDir: string): ParsedChapter {
  const doc = parse(html);
  const rootElement = doc.childNodes.find((node): node is ElementNode => 'tagName' in node) ?? null;
  const titleEl = findChild(findChild(rootElement, 'head'), 'title');
  let title = titleEl
    ? titleEl.childNodes
        .filter(isTextNode)
        .map((node) => node.value)
        .join('')
        .trim()
    : '';
  const body = findChild(rootElement, 'body');
  if (!body) {
    return { title: '', contentHtml: '', refs: [], baseDir, truncated: false };
  }
  const refs: string[] = [];
  sanitizeChildren(body, refs);
  if (!title) title = firstHeadingText(body) ?? '';
  const serialized = serialize(body);
  const truncated = serialized.length > limit;
  return {
    title,
    contentHtml: truncated ? truncateToCodePoints(serialized, limit) : serialized,
    refs,
    baseDir,
    truncated,
  };
}

const COVER_PROPERTY = 'cover-image';

/**
 * Convert a validated EPUB archive into an authoring draft. `bytes` must
 * already have passed {@link validateArchive}. Out-of-schema metadata is
 * clamped with a warning; the final publication is validated.
 */
export async function convertEpubToDraft(
  bytes: Uint8Array,
  options?: EpubToDraftOptions,
): Promise<EpubToDraftResult> {
  const chapterLimit = options?.chapterContentLimit ?? DEFAULT_CHAPTER_LIMIT;
  const warnings: string[] = [];

  const entries = await readZipEntries(bytes);
  const containerEntry = entries.get('META-INF/container.xml');
  if (!containerEntry) {
    throw new Error('EPUB archive is missing META-INF/container.xml');
  }
  const opfPath = parseContainerPath(new TextDecoder().decode(containerEntry));
  if (!opfPath) {
    throw new Error('EPUB container.xml does not reference an OPF package document');
  }
  const opfEntry = entries.get(opfPath);
  if (!opfEntry) {
    throw new Error(`EPUB package document not found: ${opfPath}`);
  }
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opf: OpfData = parseOpf(new TextDecoder().decode(opfEntry));

  const assets: AssetCandidate[] = [];
  const usedNames = new Map<string, number>();
  let totalAssetBytes = 0;
  let coverCandidateId: string | null = null;
  let coverItemSeen = false;
  const stylesheetAssetIds: string[] = [];

  for (const item of opf.manifest) {
    const isCover = item.properties.includes(COVER_PROPERTY);
    if (isCover) coverItemSeen = true;
    if (!ELIGIBLE_MEDIA_TYPES.has(item.mediaType)) {
      if (NON_ELIGIBLE_MEDIA_PREFIXES.some((prefix) => item.mediaType.startsWith(prefix))) {
        warnings.push(
          `Media item "${item.href}" has non-eligible media type "${item.mediaType}" and was skipped`,
        );
      }
      continue;
    }
    const path = normalizeArchivePath(opfDir, item.href);
    const entry = entries.get(path);
    if (!entry) {
      warnings.push(`Media item "${item.href}" could not be read from the archive`);
      continue;
    }
    const perTypeLimit =
      item.mediaType === 'text/css' ? MAX_AUTHOR_STYLESHEET_BYTES : MAX_AUTHOR_IMAGE_BYTES;
    if (entry.length > perTypeLimit) {
      warnings.push(
        `Media item "${item.href}" exceeds the ${String(perTypeLimit)}-byte limit and was skipped`,
      );
      continue;
    }
    if (totalAssetBytes + entry.length > MAX_AUTHOR_ASSETS_TOTAL_BYTES) {
      warnings.push(
        `Media item "${item.href}" exceeds the total asset byte budget and was skipped`,
      );
      continue;
    }
    if (assets.length >= MAX_AUTHOR_ASSET_COUNT) {
      warnings.push(`Media item "${item.href}" exceeds the maximum asset count and was skipped`);
      continue;
    }
    const candidate: AssetCandidate = {
      id: crypto.randomUUID(),
      name: uniqueName(usedNames, path.slice(path.lastIndexOf('/') + 1)),
      mediaType: item.mediaType as EligibleMediaType,
      sha256: await sha256Hex(entry),
      bytes: entry,
      sizeBytes: entry.length,
    };
    assets.push(candidate);
    totalAssetBytes += entry.length;
    if (isCover) coverCandidateId = candidate.id;
    if (candidate.mediaType === 'text/css') stylesheetAssetIds.push(candidate.id);
  }
  if (coverItemSeen && !coverCandidateId) {
    warnings.push('The cover image was not eligible and coverImageAssetId was left unset');
  }

  const manifestById = new Map(opf.manifest.map((item) => [item.id, item]));
  const manifestPaths = new Set(
    opf.manifest.map((item) => normalizeArchivePath(opfDir, item.href)),
  );
  const chapters: ChapterDraft[] = [];
  const usedIds = new Set<string>();
  let assetReferencesUnresolved = 0;

  for (const [index, idref] of opf.spine.entries()) {
    const item = manifestById.get(idref);
    if (!item) {
      warnings.push(`Spine itemref "${idref}" does not match a manifest item`);
      continue;
    }
    const path = normalizeArchivePath(opfDir, item.href);
    const entry = entries.get(path);
    if (!entry) {
      warnings.push(`Spine chapter "${item.href}" could not be read from the archive`);
      continue;
    }
    const baseDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const chapter = parseChapterXhtml(new TextDecoder().decode(entry), chapterLimit, baseDir);
    if (chapter.truncated) {
      warnings.push(
        `Chapter "${item.href}" exceeded ${String(chapterLimit)} characters and was truncated`,
      );
    }
    chapters.push({
      id: allocateChapterId(idref, index, usedIds),
      title: (chapter.title || `Chapter ${index + 1}`).slice(0, 255),
      order: index,
      contentHtml: chapter.contentHtml,
    });
    for (const ref of chapter.refs) {
      const target = normalizeArchivePath(chapter.baseDir, ref);
      if (target && manifestPaths.has(target)) assetReferencesUnresolved += 1;
    }
  }

  const metadata = opf.metadata;
  const meta = (key: string, max: number): string | undefined => {
    const value = metadata.get(key)?.[0];
    return value ? truncateToCodePoints(value, max) : undefined;
  };
  const creators = (metadata.get('creator') ?? [])
    .map((name) => truncateToCodePoints(name, 255))
    .filter((name) => name.length > 0);
  const publicationInput = {
    title: meta('title', 500) ?? 'Untitled',
    creators: creators.length > 0 ? creators : ['Anonymous'],
    language: meta('language', 10) ?? 'en',
    identifier: meta('identifier', 255),
    description: meta('description', 5000),
    publisher: meta('publisher', 255),
    rights: meta('rights', 500),
    coverImageAssetId: coverCandidateId,
    stylesheetAssetIds,
    chapters,
  };
  const parsed = AuthorPublicationSchema.safeParse(publicationInput);
  if (!parsed.success) {
    throw new Error(
      `Converted publication failed schema validation: ${JSON.stringify(parsed.error.issues)}`,
    );
  }

  return {
    publication: parsed.data,
    assets,
    warnings,
    assetReferencesUnresolved,
  };
}
