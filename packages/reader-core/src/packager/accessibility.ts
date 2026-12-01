import type { AuthorPublication, ChapterDraft } from '@do-epub-studio/shared';
import {
  parseAuthorContent,
  type AuthorContentElementNode,
  type AuthorContentNode,
} from '../author-content';
import { escapeXml } from './serializer';

export type AuthorAccessibilityAdvisoryCode =
  | 'missing-alt-text'
  | 'heading-skip'
  | 'duplicate-h1'
  | 'empty-link'
  | 'missing-language'
  | 'missing-discovery-metadata'
  | 'unverified-alt-text-claim'
  | 'unverified-page-navigation-claim'
  | 'missing-page-source';

export interface AuthorAccessibilityAdvisory {
  readonly code: AuthorAccessibilityAdvisoryCode;
  readonly severity: 'warning' | 'info';
  readonly chapterId?: string;
  readonly chapterTitle?: string;
  readonly count?: number;
  readonly detail: string;
}

export interface AuthorPageBreakTarget {
  readonly chapterId: string;
  readonly id: string;
  readonly label: string;
}

export interface AuthorAccessibilityAuditResult {
  readonly baseline: 'EPUB Accessibility 1.1';
  readonly isCertification: false;
  readonly manualReviewRequired: true;
  readonly advisories: readonly AuthorAccessibilityAdvisory[];
  readonly stats: {
    readonly totalImages: number;
    readonly missingAltImages: number;
    readonly headingSkips: number;
    readonly emptyLinks: number;
    readonly pageBreaks: number;
  };
  readonly pageBreaks: readonly AuthorPageBreakTarget[];
}

const BCP47_LANGUAGE_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/;
const HEADING_LEVELS: Record<string, number> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

function getAttr(node: AuthorContentElementNode, name: string): string | undefined {
  return node.attributes.find((attr) => attr.name === name)?.value;
}

function collectText(nodes: readonly AuthorContentNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += node.value;
    } else {
      out += collectText(node.children);
    }
  }
  return out.trim();
}

function hasNamedImageDescendant(nodes: readonly AuthorContentNode[]): boolean {
  for (const node of nodes) {
    if (node.type !== 'element') continue;
    if (node.tag === 'img' && (getAttr(node, 'alt')?.trim().length ?? 0) > 0) return true;
    if (hasNamedImageDescendant(node.children)) return true;
  }
  return false;
}

function walkAuthorElements(
  nodes: readonly AuthorContentNode[],
  visit: (element: AuthorContentElementNode) => void,
): void {
  for (const node of nodes) {
    if (node.type !== 'element') continue;
    visit(node);
    walkAuthorElements(node.children, visit);
  }
}

/** Extract authored `role="doc-pagebreak"` targets in deterministic chapter and document order. */
export function extractChapterPageBreaks(
  sortedChapters: readonly ChapterDraft[],
): AuthorPageBreakTarget[] {
  const results: AuthorPageBreakTarget[] = [];
  for (const chapter of sortedChapters) {
    const seenIds = new Set<string>();
    const tree = parseAuthorContent(chapter.contentHtml);
    walkAuthorElements(tree, (element) => {
      if (element.tag !== 'span' || getAttr(element, 'role') !== 'doc-pagebreak') return;
      const id = getAttr(element, 'id')?.trim();
      if (!id || seenIds.has(id)) return;
      seenIds.add(id);
      const label =
        getAttr(element, 'aria-label')?.trim() ||
        getAttr(element, 'title')?.trim() ||
        collectText(element.children) ||
        id;
      results.push({ chapterId: chapter.id, id, label });
    });
  }
  return results;
}

/**
 * Run a deterministic, non-certifying pre-publish EPUB Accessibility 1.1 advisory audit
 * over an `AuthorPublication` draft (ADR-1017 / ADR-1020 / #1543).
 */
export function auditAuthorPublicationAccessibility(
  publication: AuthorPublication,
): AuthorAccessibilityAuditResult {
  const sortedChapters = [...publication.chapters].sort((a, b) => a.order - b.order);
  const advisories: AuthorAccessibilityAdvisory[] = [];
  const pageBreaks = extractChapterPageBreaks(sortedChapters);

  let totalImages = 0;
  let missingAltImages = 0;
  let headingSkips = 0;
  let emptyLinks = 0;

  if (!publication.language || !BCP47_LANGUAGE_RE.test(publication.language.trim())) {
    advisories.push({
      code: 'missing-language',
      severity: 'warning',
      detail: 'Publication language must be a valid BCP 47 tag (for example "en" or "de").',
    });
  }

  for (const chapter of sortedChapters) {
    const tree = parseAuthorContent(chapter.contentHtml);
    let chapterMissingAlt = 0;
    let chapterHeadingSkips = 0;
    let chapterDuplicateH1 = 0;
    let chapterEmptyLinks = 0;
    // Every packaged chapter wraps content under `<h1 id="chapter-title">`,
    // so chapter body headings start at level 1 context (`<h2>` is next).
    let lastHeadingLevel = 1;

    walkAuthorElements(tree, (element) => {
      if (element.tag === 'img') {
        totalImages += 1;
        const alt = getAttr(element, 'alt')?.trim() ?? '';
        const role = getAttr(element, 'role');
        const decorative = role === 'presentation' || role === 'none';
        if (!decorative && alt.length === 0) {
          chapterMissingAlt += 1;
          missingAltImages += 1;
        }
        return;
      }

      const headingLevel = HEADING_LEVELS[element.tag];
      if (headingLevel !== undefined) {
        if (headingLevel === 1) {
          chapterDuplicateH1 += 1;
        } else if (headingLevel > lastHeadingLevel + 1) {
          chapterHeadingSkips += 1;
          headingSkips += 1;
        }
        lastHeadingLevel = headingLevel;
        return;
      }

      if (element.tag === 'a') {
        const text = collectText(element.children);
        const title = getAttr(element, 'title')?.trim() ?? '';
        if (text.length === 0 && title.length === 0 && !hasNamedImageDescendant(element.children)) {
          chapterEmptyLinks += 1;
          emptyLinks += 1;
        }
      }
    });

    if (chapterMissingAlt > 0) {
      advisories.push({
        code: 'missing-alt-text',
        severity: 'warning',
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        count: chapterMissingAlt,
        detail: `${chapterMissingAlt} image(s) in "${chapter.title}" lack descriptive alt text (or role="presentation" if decorative).`,
      });
    }
    if (chapterDuplicateH1 > 0) {
      advisories.push({
        code: 'duplicate-h1',
        severity: 'warning',
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        count: chapterDuplicateH1,
        detail: `"${chapter.title}" contains ${chapterDuplicateH1} extra <h1> element(s); chapter titles already render as <h1>.`,
      });
    }
    if (chapterHeadingSkips > 0) {
      advisories.push({
        code: 'heading-skip',
        severity: 'warning',
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        count: chapterHeadingSkips,
        detail: `"${chapter.title}" skips ${chapterHeadingSkips} heading level(s) (use sequential h2 -> h3 -> h4).`,
      });
    }
    if (chapterEmptyLinks > 0) {
      advisories.push({
        code: 'empty-link',
        severity: 'warning',
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        count: chapterEmptyLinks,
        detail: `"${chapter.title}" contains ${chapterEmptyLinks} link(s) without accessible link text.`,
      });
    }
  }

  const a11y = publication.accessibility;
  if (!a11y || !a11y.summary?.trim()) {
    advisories.push({
      code: 'missing-discovery-metadata',
      severity: 'info',
      detail:
        'Add EPUB Accessibility 1.1 discovery metadata and an accessibility summary in Publication Metadata.',
    });
  }

  if (a11y?.features.includes('alternativeText') && missingAltImages > 0) {
    advisories.push({
      code: 'unverified-alt-text-claim',
      severity: 'warning',
      count: missingAltImages,
      detail:
        'Metadata declares "alternativeText", but one or more images lack alt text; alternativeText will be omitted from OPF until fixed.',
    });
  }

  if (a11y?.features.includes('pageNavigation') && pageBreaks.length === 0) {
    advisories.push({
      code: 'unverified-page-navigation-claim',
      severity: 'warning',
      detail:
        'Metadata declares "pageNavigation", but no page-break markers exist; pageNavigation will be omitted from OPF until page breaks are authored.',
    });
  }

  if (pageBreaks.length > 0 && !a11y?.pageBreakSource?.trim()) {
    advisories.push({
      code: 'missing-page-source',
      severity: 'info',
      detail:
        'Page breaks are present; specify a print-equivalent Page Break Source (dc:source) in Publication Metadata.',
    });
  }

  return {
    baseline: 'EPUB Accessibility 1.1',
    isCertification: false,
    manualReviewRequired: true,
    advisories,
    stats: {
      totalImages,
      missingAltImages,
      headingSkips,
      emptyLinks,
      pageBreaks: pageBreaks.length,
    },
    pageBreaks,
  };
}

/**
 * Build deterministic W3C EPUB Accessibility 1.1 OPF `<meta property="schema:*">` elements.
 * Never claims `alternativeText` when images lack alt text and never claims `pageNavigation`
 * when no page breaks are present.
 */
export function buildAccessibilityOpfMeta(
  publication: AuthorPublication,
  audit: AuthorAccessibilityAuditResult,
): string[] {
  const a11y = publication.accessibility;
  const hasImages = audit.stats.totalImages > 0 || Boolean(publication.coverImageAssetId);
  const hasPageBreaks = audit.pageBreaks.length > 0;

  const accessModes = a11y
    ? [...new Set(a11y.accessModes)]
    : hasImages
      ? ['textual', 'visual']
      : ['textual'];

  const accessModeSufficient = a11y
    ? [...new Set(a11y.accessModeSufficient)]
    : audit.stats.missingAltImages === 0
      ? ['textual']
      : ['textual,visual'];

  const rawFeatures = a11y
    ? [...a11y.features]
    : ['structuralNavigation', 'tableOfContents', 'readingOrder'];
  if (hasPageBreaks && !rawFeatures.includes('pageNavigation')) {
    rawFeatures.push('pageNavigation');
  }
  const verifiedFeatures = [...new Set(rawFeatures)].filter((feature) => {
    if (feature === 'alternativeText' && audit.stats.missingAltImages > 0) return false;
    if (feature === 'pageNavigation' && !hasPageBreaks) return false;
    return true;
  });

  const hazards = a11y ? [...new Set(a11y.hazards)] : ['unknown'];
  const summary = a11y?.summary?.trim();
  const pageBreakSource = a11y?.pageBreakSource?.trim();

  const lines: string[] = [];
  if (pageBreakSource) {
    lines.push(`<dc:source>${escapeXml(pageBreakSource)}</dc:source>`);
  }
  for (const mode of accessModes) {
    lines.push(`<meta property="schema:accessMode">${escapeXml(mode)}</meta>`);
  }
  for (const sufficient of accessModeSufficient) {
    lines.push(`<meta property="schema:accessModeSufficient">${escapeXml(sufficient)}</meta>`);
  }
  for (const feature of verifiedFeatures) {
    lines.push(`<meta property="schema:accessibilityFeature">${escapeXml(feature)}</meta>`);
  }
  for (const hazard of hazards) {
    lines.push(`<meta property="schema:accessibilityHazard">${escapeXml(hazard)}</meta>`);
  }
  if (summary) {
    lines.push(`<meta property="schema:accessibilitySummary">${escapeXml(summary)}</meta>`);
  }
  return lines;
}

/** Build EPUB 3.3 `landmarks` navigation element for `nav.xhtml`. */
export function buildLandmarksNav(sortedChapters: readonly ChapterDraft[]): string {
  const firstChapter = sortedChapters[0];
  const items = [
    '        <li><a epub:type="toc" href="nav.xhtml#toc">Table of Contents</a></li>',
    firstChapter
      ? `        <li><a epub:type="bodymatter" href="chapters/${escapeXml(firstChapter.id)}.xhtml">${escapeXml(firstChapter.title)}</a></li>`
      : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  return `    <nav epub:type="landmarks" id="landmarks" role="doc-landmarks" aria-label="Landmarks">
      <h2>Landmarks</h2>
      <ol>
${items}
      </ol>
    </nav>`;
}

/** Build EPUB 3.3 `page-list` navigation element when authored page breaks exist. */
export function buildPageListNav(pageBreaks: readonly AuthorPageBreakTarget[]): string {
  if (pageBreaks.length === 0) return '';
  const items = pageBreaks
    .map(
      (target) =>
        `        <li><a href="chapters/${escapeXml(target.chapterId)}.xhtml#${escapeXml(target.id)}">${escapeXml(target.label)}</a></li>`,
    )
    .join('\n');

  return `\n    <nav epub:type="page-list" id="page-list" role="doc-pagelist" aria-label="Page List">
      <h2>Page List</h2>
      <ol>
${items}
      </ol>
    </nav>`;
}
