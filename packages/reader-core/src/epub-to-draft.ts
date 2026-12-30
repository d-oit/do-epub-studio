/**
 * EPUB → AuthorPublication draft conversion (issue #1544 Part A).
 * Worker-safe: no DOM Document/DOMPurify — parse5 for HTML, saxes/fflate IO
 * in `epub-draft-io`. Input bytes MUST already have passed
 * {@link validateArchive}; hostile archives are rejected at that boundary.
 */
import { parse, serialize, type DefaultTreeAdapterMap } from 'parse5';
import {
  AuthorPublicationSchema,
  type AuthorPublication,
  type ChapterDraft,
} from '@do-epub-studio/shared';
import { EPUB_ADD_ATTR, EPUB_ALLOWED_TAGS, SVG_EVENT_ATTRS } from './sanitizer-allowlists';
import {
  firstHeadingText,
  findChild,
  isSafeHref,
  isTextNode,
  truncateSafeFragment,
  truncateToCodePoints,
  buildChapterRef,
} from './epub-draft-content';
import {
  EpubDraftImportError,
  allocateChapterId,
  normalizeArchivePath,
  parseContainerPath,
  parseOpf,
  readZipEntries,
  validateXmlDocument,
  type OpfData,
  type XmlReadBudget,
} from './epub-draft-io';
import { collectEpubAssets, type AssetCandidate } from './epub-draft-assets';
export type { AssetCandidate } from './epub-draft-assets';

export { EpubDraftImportError } from './epub-draft-io';

type ChildNode = DefaultTreeAdapterMap['childNode'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];
type ElementNode = DefaultTreeAdapterMap['element'];

const DEFAULT_CHAPTER_LIMIT = 500_000;
export const EPUB_DRAFT_IMPORT_LIMITS = Object.freeze({
  maxCompressedBytes: 16 * 1024 * 1024,
  maxExpandedBytes: 32 * 1024 * 1024,
  maxExpandedEntryBytes: 8 * 1024 * 1024,
  maxEntryCount: 2_000,
  maxCompressionRatio: 10,
  maxXmlDocumentBytes: 2 * 1024 * 1024,
  maxXmlNestingDepth: 256,
  maxXmlElementCount: 100_000,
  maxParseDurationMs: 5_000,
});

const ALLOWED_TAGS = new Set<string>(EPUB_ALLOWED_TAGS);
const ALLOWED_ATTRS = new Set<string>([
  ...EPUB_ADD_ATTR,
  'alt',
  'aria-label',
  'class',
  'colspan',
  'dir',
  'headers',
  'id',
  'lang',
  'role',
  'rowspan',
  'scope',
  'title',
]);
const DROP_CONTENT_TAGS = new Set([
  'button',
  'embed',
  'form',
  'iframe',
  'input',
  'noscript',
  'object',
  'script',
  'select',
  'style',
  'template',
  'textarea',
]);
const EVENT_ATTRS = new Set<string>(SVG_EVENT_ATTRS);
const REF_ATTRIBUTES = new Set(['href', 'src', 'xlink:href']);
const SVG_REFERENCE_ATTRS = new Set([
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
]);

export interface EpubToDraftOptions {
  chapterContentLimit?: number;
}

export interface EpubToDraftResult {
  publication: AuthorPublication;
  assets: AssetCandidate[];
  warnings: string[];
  assetReferencesUnresolved: number;
  /** IDs of publication chapters whose content was truncated to the limit. */
  truncatedChapters: string[];
  /** Cross-chapter links whose target could not be resolved to a draft chapter. */
  unresolvedChapterRefs: number;
}

/** Walk and sanitize a node's children in place; image paths become draft asset refs. */
function sanitizeChildren(
  parent: ParentNode,
  refs: string[],
  chapterBaseDir: string,
  assetPathToId: ReadonlyMap<string, string>,
  sourcePathToChapterId: ReadonlyMap<string, string>,
  unresolvedChapterRefs: { count: number },
  depth = 0,
): void {
  if (depth > 128) {
    parent.childNodes = parent.childNodes.filter((child) => child.nodeName === '#text');
    return;
  }
  const output: ChildNode[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeName === '#text') {
      output.push(child);
      continue;
    }
    if ('tagName' in child) {
      const tag = child.tagName.toLowerCase();
      if (DROP_CONTENT_TAGS.has(tag)) continue;
      if (!ALLOWED_TAGS.has(tag)) {
        sanitizeChildren(
          child,
          refs,
          chapterBaseDir,
          assetPathToId,
          sourcePathToChapterId,
          unresolvedChapterRefs,
          depth + 1,
        );
        for (const grandchild of child.childNodes) output.push(grandchild);
        continue;
      }
      const safeAttrs = [];
      for (const attr of child.attrs) {
        const name = attr.name.toLowerCase();
        if (
          name === 'style' ||
          name.startsWith('on') ||
          EVENT_ATTRS.has(name) ||
          !ALLOWED_ATTRS.has(name) ||
          (SVG_REFERENCE_ATTRS.has(name) &&
            (attr.value.includes('\\') || attr.value.toLowerCase().includes('url(')))
        )
          continue;
        if (name === 'src') {
          if (tag !== 'img') continue;
          const assetId = assetPathToId.get(normalizeArchivePath(chapterBaseDir, attr.value));
          if (!assetId) {
            refs.push(attr.value);
            continue;
          }
          attr.value = `asset:${assetId}`;
        } else if (REF_ATTRIBUTES.has(name)) {
          if (name !== 'href' || tag !== 'a' || !isSafeHref(attr.value)) continue;
          // Rewrite cross-chapter links to the internal `chapter:` scheme so
          // packaging can resolve them to the generated chapter paths.
          const href = attr.value.trim();
          if (href.startsWith('chapter:')) {
            // Already an internal ref — keep as-is (idempotent re-import).
          } else if (!href.startsWith('#') && !href.includes(':')) {
            // Relative path — check if it resolves to a known spine chapter.
            const hashIndex = href.indexOf('#');
            const pathPart = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
            const fragment = hashIndex >= 0 ? href.slice(hashIndex + 1) : null;
            const targetPath = normalizeArchivePath(chapterBaseDir, pathPart);
            const targetChapterId = targetPath ? sourcePathToChapterId.get(targetPath) : undefined;
            if (targetChapterId) {
              attr.value = buildChapterRef(targetChapterId, fragment || null);
            } else if (targetPath && pathPart) {
              // Path looks like a chapter link but target is unknown — strip and count.
              unresolvedChapterRefs.count += 1;
              continue;
            }
          }
        }
        safeAttrs.push(attr);
      }
      child.attrs = safeAttrs;
      sanitizeChildren(
        child,
        refs,
        chapterBaseDir,
        assetPathToId,
        sourcePathToChapterId,
        unresolvedChapterRefs,
        depth + 1,
      );
      output.push(child);
      continue;
    }
    output.push(child);
  }
  parent.childNodes = output;
}

interface ParsedChapter {
  title: string;
  contentHtml: string;
  refs: string[];
  truncated: boolean;
}

function parseChapterXhtml(
  source: string,
  limit: number,
  baseDir: string,
  assetPathToId: ReadonlyMap<string, string>,
  sourcePathToChapterId: ReadonlyMap<string, string>,
  unresolvedChapterRefs: { count: number },
  xmlBudget: XmlReadBudget,
): ParsedChapter {
  validateXmlDocument(source, xmlBudget);
  const doc = parse(source);
  if (Date.now() > xmlBudget.deadline) {
    throw new EpubDraftImportError('EPUB_IMPORT_LIMIT', 'EPUB import exceeded its time budget');
  }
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
    return { title: '', contentHtml: '', refs: [], truncated: false };
  }
  const refs: string[] = [];
  sanitizeChildren(
    body,
    refs,
    baseDir,
    assetPathToId,
    sourcePathToChapterId,
    unresolvedChapterRefs,
  );
  if (!title) title = firstHeadingText(body) ?? '';
  const serialized = serialize(body);
  const truncated = serialized.length > limit;
  const contentHtml = truncated ? truncateSafeFragment(serialized, limit) : serialized;
  if (Date.now() > xmlBudget.deadline) {
    throw new EpubDraftImportError('EPUB_IMPORT_LIMIT', 'EPUB import exceeded its time budget');
  }
  return { title, contentHtml, refs, truncated };
}

/**
 * Convert a validated EPUB archive into an authoring draft. `bytes` must
 * already have passed {@link validateArchive}. Out-of-schema metadata is
 * clamped with a warning; the final publication is validated.
 */
export async function convertEpubToDraft(
  bytes: Uint8Array,
  options?: EpubToDraftOptions,
): Promise<EpubToDraftResult> {
  if (bytes.length > EPUB_DRAFT_IMPORT_LIMITS.maxCompressedBytes) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_LIMIT',
      'EPUB import exceeded its compressed-size limit',
    );
  }
  const deadline = Date.now() + EPUB_DRAFT_IMPORT_LIMITS.maxParseDurationMs;
  const xmlBudget: XmlReadBudget = {
    deadline,
    maxNestingDepth: EPUB_DRAFT_IMPORT_LIMITS.maxXmlNestingDepth,
    maxElementCount: EPUB_DRAFT_IMPORT_LIMITS.maxXmlElementCount,
    elementsParsed: 0,
  };
  const chapterLimit = Math.min(
    options?.chapterContentLimit ?? DEFAULT_CHAPTER_LIMIT,
    DEFAULT_CHAPTER_LIMIT,
  );
  const warnings: string[] = [];
  const addWarning = (message: string) => {
    if (warnings.length < 100) warnings.push(message);
  };
  const safeRef = (value: string) => truncateToCodePoints(value, 120);
  const entries = await readZipEntries(bytes, {
    maxExpandedBytes: EPUB_DRAFT_IMPORT_LIMITS.maxExpandedBytes,
    maxEntryBytes: EPUB_DRAFT_IMPORT_LIMITS.maxExpandedEntryBytes,
    maxEntryCount: EPUB_DRAFT_IMPORT_LIMITS.maxEntryCount,
    deadline,
  });
  const containerEntry = entries.get('META-INF/container.xml');
  if (!containerEntry) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_INVALID',
      'EPUB archive is missing META-INF/container.xml',
    );
  }
  if (containerEntry.length > EPUB_DRAFT_IMPORT_LIMITS.maxXmlDocumentBytes) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_LIMIT',
      'EPUB container exceeds its XML document limit',
    );
  }
  const rawOpfPath = parseContainerPath(new TextDecoder().decode(containerEntry), xmlBudget);
  const opfPath = rawOpfPath ? normalizeArchivePath('', rawOpfPath) : '';
  if (!opfPath) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_INVALID',
      'EPUB container does not reference a safe OPF package document',
    );
  }
  const opfEntry = entries.get(opfPath);
  if (!opfEntry) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_INVALID',
      'EPUB package document is missing from the archive',
    );
  }
  if (opfEntry.length > EPUB_DRAFT_IMPORT_LIMITS.maxXmlDocumentBytes) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_LIMIT',
      'EPUB package document exceeds its XML document limit',
    );
  }
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opf: OpfData = parseOpf(new TextDecoder().decode(opfEntry), xmlBudget);

  const { assets, assetPathToId, coverCandidateId, stylesheetAssetIds } = await collectEpubAssets(
    entries,
    opf,
    opfDir,
    addWarning,
    safeRef,
  );

  const manifestById = new Map(opf.manifest.map((item) => [item.id, item]));
  const manifestPaths = new Set(
    opf.manifest
      .map((item) => normalizeArchivePath(opfDir, item.href))
      .filter((path) => path.length > 0),
  );
  const chapters: ChapterDraft[] = [];
  const truncatedChapters: string[] = [];
  const usedIds = new Set<string>();
  let assetReferencesUnresolved = 0;
  const unresolvedChapterRefs = { count: 0 };

  // Pass 1: collect valid spine entries and allocate chapter IDs so that
  // cross-chapter links can be resolved during content parsing (pass 2).
  interface SpineEntry {
    index: number;
    idref: string;
    path: string;
    baseDir: string;
    entry: Uint8Array;
    chapterId: string;
  }
  const spineEntries: SpineEntry[] = [];
  const sourcePathToChapterId = new Map<string, string>();

  for (const [index, idref] of opf.spine.entries()) {
    if (spineEntries.length >= 100) {
      addWarning('Additional spine chapters were skipped after the 100-chapter authoring limit');
      break;
    }
    const item = manifestById.get(idref);
    if (!item) {
      addWarning(`Spine itemref "${safeRef(idref)}" does not match a manifest item`);
      continue;
    }
    const path = normalizeArchivePath(opfDir, item.href);
    if (!path || path.length > 2048) {
      addWarning(
        `Spine chapter "${safeRef(item.href)}" has an unsafe or overlong path and was skipped`,
      );
      continue;
    }
    const entry = entries.get(path);
    if (!entry) {
      addWarning(`Spine chapter "${safeRef(item.href)}" could not be read from the archive`);
      continue;
    }
    if (entry.length > EPUB_DRAFT_IMPORT_LIMITS.maxXmlDocumentBytes) {
      addWarning(
        `Spine chapter "${safeRef(item.href)}" exceeds its XML document limit and was skipped`,
      );
      continue;
    }
    const chapterId = allocateChapterId(idref, index, usedIds);
    const baseDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    spineEntries.push({ index, idref, path, baseDir, entry, chapterId });
    sourcePathToChapterId.set(path, chapterId);
  }

  // Pass 2: parse chapter content with the full source-path → chapter-ID map
  // available for cross-chapter link rewriting.
  for (const spineEntry of spineEntries) {
    const { index, idref, path, baseDir, entry, chapterId } = spineEntry;
    const item = manifestById.get(idref);
    const chapter = parseChapterXhtml(
      new TextDecoder().decode(entry),
      chapterLimit,
      baseDir,
      assetPathToId,
      sourcePathToChapterId,
      unresolvedChapterRefs,
      xmlBudget,
    );
    if (chapter.truncated) {
      truncatedChapters.push(chapterId);
      addWarning(
        `Chapter "${safeRef(item?.href ?? idref)}" exceeded ${String(chapterLimit)} characters and was truncated`,
      );
    }
    chapters.push({
      id: chapterId,
      title: truncateToCodePoints(chapter.title || `Chapter ${index + 1}`, 255),
      order: index,
      contentHtml: chapter.contentHtml,
      sourceRef: path,
    });
    for (const ref of chapter.refs) {
      const target = normalizeArchivePath(baseDir, ref);
      if (target && manifestPaths.has(target)) assetReferencesUnresolved += 1;
    }
  }

  if (unresolvedChapterRefs.count > 0) {
    addWarning(
      `${String(unresolvedChapterRefs.count)} cross-chapter link(s) could not be resolved and were removed`,
    );
  }

  const metadata = opf.metadata;
  const meta = (key: string, max: number): string | undefined => {
    const value = metadata.get(key)?.[0];
    return value ? truncateToCodePoints(value, max) : undefined;
  };
  const creators = (metadata.get('creator') ?? [])
    .slice(0, 20)
    .map((name) => truncateToCodePoints(name, 255))
    .filter((name) => name.length > 0);
  const language = meta('language', 10);
  const publicationInput = {
    title: meta('title', 500) ?? 'Untitled',
    creators: creators.length > 0 ? creators : ['Anonymous'],
    language: language && language.length >= 2 ? language : 'en',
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
    throw new EpubDraftImportError(
      'EPUB_IMPORT_INVALID',
      'Converted EPUB metadata is outside authoring limits',
    );
  }

  return {
    publication: parsed.data,
    assets,
    warnings,
    assetReferencesUnresolved,
    truncatedChapters,
    unresolvedChapterRefs: unresolvedChapterRefs.count,
  };
}
