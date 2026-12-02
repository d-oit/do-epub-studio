import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { AuthorPublication } from '@do-epub-studio/shared';
import { assessAccessibility, parseAccessibilityFromOpf } from '../epub-accessibility';
import { auditAuthorPublicationAccessibility, packageEpub3, type PackagedAsset } from '../packager';

const FIXED_MODIFIED_AT = '2026-11-30T00:00:00Z';
const SAMPLE_IMAGE_ID = '550e8400-e29b-41d4-a716-446655440001';
const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function readEntry(files: Record<string, Uint8Array>, path: string): string {
  const bytes = files[path];
  if (!bytes) throw new Error(`Expected EPUB entry ${path}`);
  return strFromU8(bytes);
}

function makeAsset(): PackagedAsset {
  return {
    id: SAMPLE_IMAGE_ID,
    data: SAMPLE_PNG,
    mediaType: 'image/png',
  };
}

describe('born-accessible EPUB 3 authoring (#1543)', () => {
  it('emits deterministic EPUB Accessibility 1.1 OPF metadata, landmarks, page-list, and round-trips through parseAccessibilityFromOpf', async () => {
    const publication: AuthorPublication = {
      title: 'Accessible Monograph',
      creators: ['Ada Lovelace'],
      language: 'en',
      stylesheetAssetIds: [],
      accessibility: {
        accessModes: ['textual', 'visual'],
        accessModeSufficient: ['textual'],
        features: [
          'structuralNavigation',
          'tableOfContents',
          'alternativeText',
          'readingOrder',
          'pageNavigation',
        ],
        hazards: ['none'],
        summary: 'All illustrations carry descriptive alt text and print page markers.',
        pageBreakSource: 'Print Edition ISBN 978-0-00-000000-0',
      },
      chapters: [
        {
          id: 'ch-1',
          title: 'Foundations',
          order: 0,
          contentHtml: `<p><span id="page-1" role="doc-pagebreak" aria-label="1"></span>Opening text.</p>
            <h2>Diagram</h2>
            <p><img src="asset:${SAMPLE_IMAGE_ID}" alt="Architecture diagram showing reader pipeline" /></p>
            <p><span id="page-2" role="doc-pagebreak" aria-label="2"></span>Continued text.</p>`,
        },
      ],
    };

    const first = await packageEpub3(publication, [makeAsset()], {
      identifier: 'urn:uuid:11111111-1111-4111-8111-111111111111',
      modifiedAt: FIXED_MODIFIED_AT,
    });
    const second = await packageEpub3(publication, [makeAsset()], {
      identifier: 'urn:uuid:11111111-1111-4111-8111-111111111111',
      modifiedAt: FIXED_MODIFIED_AT,
    });
    expect(Buffer.from(first)).toEqual(Buffer.from(second));

    const files = unzipSync(first);
    const opfXml = readEntry(files, 'OEBPS/content.opf');
    const navXhtml = readEntry(files, 'OEBPS/nav.xhtml');
    const ch1Xhtml = readEntry(files, 'OEBPS/chapters/ch-1.xhtml');

    expect(opfXml).toContain('<dc:source>Print Edition ISBN 978-0-00-000000-0</dc:source>');
    expect(opfXml).toContain('<meta property="schema:accessMode">textual</meta>');
    expect(opfXml).toContain('<meta property="schema:accessMode">visual</meta>');
    expect(opfXml).toContain('<meta property="schema:accessModeSufficient">textual</meta>');
    expect(opfXml).toContain('<meta property="schema:accessibilityFeature">alternativeText</meta>');
    expect(opfXml).toContain('<meta property="schema:accessibilityFeature">pageNavigation</meta>');
    expect(opfXml).toContain('<meta property="schema:accessibilityHazard">none</meta>');
    expect(opfXml).toContain(
      '<meta property="schema:accessibilitySummary">All illustrations carry descriptive alt text and print page markers.</meta>',
    );

    const parsed = parseAccessibilityFromOpf(opfXml);
    expect(parsed.features).toEqual(
      expect.arrayContaining([
        'structuralNavigation',
        'tableOfContents',
        'alternativeText',
        'readingOrder',
        'pageNavigation',
      ]),
    );
    expect(parsed.hazards).toEqual(['none']);
    expect(parsed.summary).toBe(
      'All illustrations carry descriptive alt text and print page markers.',
    );

    const assessment = assessAccessibility({
      opfXml,
      context: {
        navXml: navXhtml,
        spinePaths: ['OEBPS/chapters/ch-1.xhtml'],
        contentSample: { 'OEBPS/chapters/ch-1.xhtml': ch1Xhtml },
      },
    });
    expect(assessment.profile).toBe('1.1');
    expect(assessment.certification).toBe('not-certified');
    expect(assessment.findings.filter((item) => item.severity === 'error')).toEqual([]);

    expect(navXhtml).toContain('xml:lang="en" lang="en"');
    expect(navXhtml).toContain('<nav epub:type="landmarks" id="landmarks" role="doc-landmarks"');
    expect(navXhtml).toContain('epub:type="bodymatter" href="chapters/ch-1.xhtml"');
    expect(navXhtml).toContain('<nav epub:type="page-list" id="page-list" role="doc-pagelist"');
    expect(navXhtml).toContain('href="chapters/ch-1.xhtml#page-1">1</a>');
    expect(navXhtml).toContain('href="chapters/ch-1.xhtml#page-2">2</a>');

    expect(ch1Xhtml).toContain('xml:lang="en" lang="en"');
    expect(ch1Xhtml).toContain('role="doc-pagebreak"');
    expect(ch1Xhtml).toContain('epub:type="pagebreak"');
  });

  it('never emits unverified alternativeText or pageNavigation claims and surfaces actionable pre-publish advisories', async () => {
    const publication: AuthorPublication = {
      title: 'Draft With Gaps',
      creators: ['Author'],
      language: 'en',
      stylesheetAssetIds: [],
      accessibility: {
        accessModes: ['textual', 'visual'],
        accessModeSufficient: ['textual'],
        features: ['structuralNavigation', 'alternativeText', 'pageNavigation'],
        hazards: ['unknown'],
      },
      chapters: [
        {
          id: 'ch-1',
          title: 'Chapter One',
          order: 0,
          contentHtml: `<h1>Nested H1</h1>
            <h3>Skipped H2</h3>
            <p><img src="asset:${SAMPLE_IMAGE_ID}" alt="" /></p>
            <p><img src="asset:${SAMPLE_IMAGE_ID}" alt="" role="presentation" /></p>
            <p><a href="#section"></a></p>`,
        },
      ],
    };

    const audit = auditAuthorPublicationAccessibility(publication);
    expect(audit.baseline).toBe('EPUB Accessibility 1.1');
    expect(audit.isCertification).toBe(false);
    expect(audit.manualReviewRequired).toBe(true);
    expect(audit.stats.totalImages).toBe(2);
    expect(audit.stats.missingAltImages).toBe(1); // decorative presentation image exempt
    expect(audit.stats.headingSkips).toBe(1);
    expect(audit.stats.emptyLinks).toBe(1);

    const codes = audit.advisories.map((item) => item.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'missing-alt-text',
        'duplicate-h1',
        'heading-skip',
        'empty-link',
        'missing-discovery-metadata',
        'unverified-alt-text-claim',
        'unverified-page-navigation-claim',
      ]),
    );

    const bytes = await packageEpub3(publication, [makeAsset()], {
      identifier: 'urn:uuid:22222222-2222-4222-8222-222222222222',
      modifiedAt: FIXED_MODIFIED_AT,
    });
    const opfXml = readEntry(unzipSync(bytes), 'OEBPS/content.opf');
    expect(opfXml).not.toContain('alternativeText');
    expect(opfXml).not.toContain('pageNavigation');
  });

  it.each([
    'zh-Hant-TW',
    'en-u-ca-gregory',
    'en-x-private',
    'x-private',
    'i-klingon',
    'zh-cmn-Hans-CN',
    'en-GB-oed',
    'en-a-foo-b-bar-x-baz',
  ])('does not warn for valid BCP 47 language tag %s', (language) => {
    const audit = auditAuthorPublicationAccessibility({
      title: 'Localized Draft',
      creators: ['Author'],
      language,
      stylesheetAssetIds: [],
      chapters: [
        {
          id: 'ch-1',
          title: 'One',
          order: 0,
          contentHtml: '<p>Text</p>',
        },
      ],
    });
    expect(audit.advisories.map((item) => item.code)).not.toContain('missing-language');
  });

  it.each(['en-u', 'en-x', 'en--US', 'en-a-foo-a-bar'])(
    'flags malformed BCP 47 language tag %s',
    (language) => {
      const audit = auditAuthorPublicationAccessibility({
        title: 'Localized Draft',
        creators: ['Author'],
        language,
        stylesheetAssetIds: [],
        chapters: [
          {
            id: 'ch-1',
            title: 'One',
            order: 0,
            contentHtml: '<p>Text</p>',
          },
        ],
      });
      expect(audit.advisories.map((item) => item.code)).toContain('missing-language');
    },
  );

  it('flags missing BCP 47 language and missing pageBreakSource when page breaks exist', () => {
    const publication: AuthorPublication = {
      title: 'Paged Draft',
      creators: ['Author'],
      language: 'en-US-invalid-too-many-subtags-here',
      stylesheetAssetIds: [],
      chapters: [
        {
          id: 'ch-1',
          title: 'One',
          order: 0,
          contentHtml: '<p><span id="p1" role="doc-pagebreak" title="1"></span>Body</p>',
        },
      ],
    };

    const audit = auditAuthorPublicationAccessibility(publication);
    const codes = audit.advisories.map((item) => item.code);
    expect(codes).toContain('missing-language');
    expect(codes).toContain('missing-page-source');
    expect(audit.stats.pageBreaks).toBe(1);
  });
});
