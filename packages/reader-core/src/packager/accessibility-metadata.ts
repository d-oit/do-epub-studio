import type { AuthorAccessibilityMetadata } from '@do-epub-studio/shared';
import { escapeXml } from './serializer';

interface PackagerChapterRef {
  id: string;
}

function metaProperties(property: string, values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  return [...new Set(values)].map(
    (value) => `<meta property="${property}">${escapeXml(value)}</meta>`,
  );
}

/**
 * EPUB Accessibility 1.1 discovery metadata as OPF `meta` properties
 * (§2.2/§3.5). Only author-declared values are emitted: discovery metadata is
 * a claim about the book and must never be inferred from content. Conformance
 * claims are validated by `AuthorAccessibilityConformanceSchema` (claim
 * pattern, certifier, and a recorded evidence note per ADR-1017).
 */
export function accessibilityMetaXml(
  accessibility: AuthorAccessibilityMetadata | undefined,
): string[] {
  if (!accessibility) return [];
  const conformance = accessibility.conformance;
  return [
    ...metaProperties('schema:accessMode', accessibility.accessModes),
    ...metaProperties('schema:accessModeSufficient', accessibility.sufficientAccessModes),
    ...metaProperties('schema:accessibilityFeature', accessibility.features),
    ...metaProperties('schema:accessibilityHazard', accessibility.hazards),
    ...metaProperties(
      'schema:accessibilitySummary',
      accessibility.summary?.trim() ? [accessibility.summary.trim()] : [],
    ),
    ...metaProperties('dcterms:conformsTo', conformance ? [conformance.claim] : []),
    ...metaProperties('a11y:certifiedBy', conformance ? [conformance.certifiedBy] : []),
    ...metaProperties(
      'a11y:certifierCredential',
      conformance?.certifierCredential ? [conformance.certifierCredential] : [],
    ),
    conformance?.certifierReport
      ? `<link rel="a11y:certifierReport" href="${escapeXml(conformance.certifierReport)}"/>`
      : null,
  ].filter((value): value is string => value !== null);
}

/**
 * The machine-derived landmarks nav (EPUB 3 §4.4.3): document position
 * landmarks only — `toc` and the first spine document as `bodymatter`. The
 * toc landmark is mandatory (EPUBCheck ERR-NAV-005 in its absence) and
 * `bodymatter` gives assistive technology a stable entry point into reading
 * order. A `page-list` nav is only emitted when page breaks are authored;
 * the authoring content vocabulary has none.
 */
export function landmarksNavXml(chapters: readonly PackagerChapterRef[]): string {
  const firstChapter = chapters[0];
  return `    <nav epub:type="landmarks" id="landmarks" role="doc-landmarks" title="Landmarks">
      <h2>Landmarks</h2>
      <ol>
        <li><a epub:type="toc" href="nav.xhtml">Table of Contents</a></li>${
          firstChapter
            ? `\n        <li><a epub:type="bodymatter" href="chapters/${escapeXml(firstChapter.id)}.xhtml">Start of Content</a></li>`
            : ''
        }
      </ol>
    </nav>`;
}
