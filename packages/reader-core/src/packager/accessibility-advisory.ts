import type { AuthorAccessibilityMetadata } from '@do-epub-studio/shared';
import { parseAuthorContent, type AuthorContentNode } from '../author-content';

export interface AccessibilityAdvisoryWarning {
  /** Stable, localizable advisory code. */
  code: string;
  /** English fallback message; the UI localizes known codes. */
  message: string;
}

export interface AccessibilityAdvisory {
  warnings: AccessibilityAdvisoryWarning[];
}

interface ChapterRef {
  id: string;
  title: string;
  contentHtml: string;
}

const HEADING_TAGS: Readonly<Record<string, number>> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

function walkContent(
  nodes: readonly AuthorContentNode[],
  visit: (node: AuthorContentNode) => void,
): void {
  const pending: AuthorContentNode[] = [];
  for (let index = nodes.length; index > 0; index -= 1) {
    const node = nodes[index - 1];
    if (node) pending.push(node);
  }
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node) continue;
    visit(node);
    if (node.type !== 'element') continue;
    for (let index = node.children.length; index > 0; index -= 1) {
      const child = node.children[index - 1];
      if (child) pending.push(child);
    }
  }
}

function checkChapterContent(chapter: ChapterRef, warnings: AccessibilityAdvisoryWarning[]): void {
  let nodes: readonly AuthorContentNode[];
  try {
    nodes = parseAuthorContent(chapter.contentHtml);
  } catch {
    return;
  }

  let previousHeadingLevel = 0;
  walkContent(nodes, (node) => {
    if (node.type !== 'element') return;
    if (node.tag === 'img') {
      const alt = node.attributes.find((attribute) => attribute.name === 'alt')?.value;
      if (alt === undefined || alt.trim() === '') {
        warnings.push({
          code: 'author.advisory.missingAlt',
          message: `Image in "${chapter.title}" has no alternative text.`,
        });
      }
    }
    const headingLevel = HEADING_TAGS[node.tag];
    if (headingLevel !== undefined) {
      if (previousHeadingLevel > 0 && headingLevel > previousHeadingLevel + 1) {
        warnings.push({
          code: 'author.advisory.headingSkip',
          message: `"${chapter.title}" skips from heading level ${previousHeadingLevel} to ${headingLevel}.`,
        });
      }
      previousHeadingLevel = headingLevel;
    }
  });
}

function checkDiscoveryMetadata(
  accessibility: AuthorAccessibilityMetadata | undefined,
  warnings: AccessibilityAdvisoryWarning[],
): void {
  const gap = (declared: boolean, code: string, message: string): void => {
    if (!declared) warnings.push({ code, message });
  };
  gap(
    Boolean(accessibility?.accessModes?.length),
    'author.advisory.missingAccessModes',
    'No schema:accessMode values are declared (EPUB Accessibility 1.1 §2.2 requires them).',
  );
  gap(
    Boolean(accessibility?.features?.length),
    'author.advisory.missingFeatures',
    'No schema:accessibilityFeature values are declared (EPUB Accessibility 1.1 §2.2 requires them).',
  );
  gap(
    Boolean(accessibility?.hazards?.length),
    'author.advisory.missingHazards',
    'No schema:accessibilityHazard values are declared (EPUB Accessibility 1.1 §2.2 requires them).',
  );
  gap(
    Boolean(accessibility?.summary?.trim()),
    'author.advisory.missingSummary',
    'No schema:accessibilitySummary is declared (recommended for discovery).',
  );
  gap(
    !accessibility?.conformance || accessibility.conformance.evidence.trim().length > 0,
    'author.advisory.unbackedConformance',
    'A conformance claim is declared without recorded evidence (ADR-1017).',
  );
}

/**
 * Pre-publish accessibility advisory for a staged manuscript draft
 * (GOAP-1025; issue #1543). Advisory only: it reports actionable gaps
 * (missing alt text, heading-level skips, missing discovery metadata)
 * without claiming or denying conformance. Publication is never blocked.
 */
export function buildAccessibilityAdvisory(publication: {
  accessibility?: AuthorAccessibilityMetadata;
  chapters: readonly ChapterRef[];
}): AccessibilityAdvisory {
  const warnings: AccessibilityAdvisoryWarning[] = [];
  for (const chapter of publication.chapters) {
    checkChapterContent(chapter, warnings);
  }
  checkDiscoveryMetadata(publication.accessibility, warnings);
  return { warnings: warnings.slice(0, 50) };
}
