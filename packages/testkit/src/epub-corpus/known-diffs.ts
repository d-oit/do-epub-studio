/**
 * Triage of expected disagreements between this corpus's expectations and
 * EPUBCheck (v5.4.x) findings.
 *
 * The differential job (scripts/diff-corpus-epubcheck.mjs) compares EPUBCheck
 * output against each fixture's manifest expectations. A finding that has a
 * triage entry here is *acknowledged* and therefore does not fail the job —
 * but it is never silently swallowed: it is reported with its rationale. Any
 * unexpected disagreement fails the job.
 *
 * Note: `verified` is true only after a live EPUBCheck 5.4.0 run reconciles
 * the specific code and rationale. The runner uses a local jar or URL; the
 * repository does not vendor EPUBCheck.
 */

export interface KnownDiff {
  fixtureId: string;
  /** EPUBCheck finding code/family we expect to disagree on. */
  epubcheckCode: string;
  scope: 'fixture' | 'fixture-hidden';
  /** What the corpus expects (our behavior). */
  expectation: string;
  /** What EPUBCheck reports and why that is not a product defect. */
  rationale: string;
  verified: boolean;
}

export const KNOWN_DIFFS: readonly KnownDiff[] = [
  {
    fixtureId: 'missing-mimetype',
    epubcheckCode: 'PKG-006',
    scope: 'fixture',
    expectation: 'The full EPUB2 package loads; the missing mimetype deviation is reported.',
    rationale:
      'EPUBCheck reports PKG-006 for a missing mimetype. This fixture intentionally omits only that entry to test reader tolerance.',
    verified: true,
  },
  {
    fixtureId: 'mimetype-not-first',
    epubcheckCode: 'PKG-006',
    scope: 'fixture',
    expectation: 'The book loads and reports MIMETYPE_NOT_FIRST.',
    rationale:
      'EPUBCheck reports PKG-006 when mimetype is not first; the reader remains tolerant of entry order.',
    verified: true,
  },
  {
    fixtureId: 'xxe-external-entity',
    epubcheckCode: 'HTM-003',
    scope: 'fixture',
    expectation: 'The entity is never expanded and no host-file content appears.',
    rationale:
      'EPUBCheck rejects external entities in EPUB 3 content documents; the fixture tests safe confinement rather than conformance.',
    verified: true,
  },
  {
    fixtureId: 'xxe-external-entity',
    epubcheckCode: 'RSC-016',
    scope: 'fixture',
    expectation: 'The unresolved entity does not expose host-file content.',
    rationale:
      'EPUBCheck reports the unexpanded entity reference as fatal; the reader safely leaves the entity unresolved.',
    verified: true,
  },
  {
    fixtureId: 'malformed-content-unclosed',
    epubcheckCode: 'RSC-005',
    scope: 'fixture',
    expectation: 'The valid archive is parsed despite deliberately non-standard content markup.',
    rationale:
      'EPUBCheck rejects the fixture’s marquee element as invalid XHTML; it intentionally exercises tolerant content parsing.',
    verified: true,
  },
  {
    fixtureId: 'svg-script',
    epubcheckCode: 'RSC-005',
    scope: 'fixture',
    expectation: 'SVG script, event, and foreignObject payloads are neutralized.',
    rationale:
      'EPUBCheck rejects the iframe nested in the hostile SVG foreignObject; the security fixture tests sanitization of that payload.',
    verified: true,
  },
  {
    fixtureId: 'unsafe-schemes',
    epubcheckCode: 'RSC-010',
    scope: 'fixture',
    expectation: 'Access-scheme values are removed before rendering.',
    rationale:
      'EPUBCheck reports the fixture’s non-standard cid resource reference; the reader removes unsafe schemes.',
    verified: true,
  },
  {
    fixtureId: 'unsafe-schemes',
    epubcheckCode: 'RSC-029',
    scope: 'fixture',
    expectation: 'Data URL values are removed before rendering.',
    rationale:
      'EPUBCheck does not allow data URLs in this context; the fixture verifies the stricter sanitizer policy.',
    verified: true,
  },
  {
    fixtureId: 'unsafe-schemes',
    epubcheckCode: 'RSC-030',
    scope: 'fixture',
    expectation: 'File URL values are removed before rendering.',
    rationale:
      'EPUBCheck forbids file URLs in EPUB content; the fixture verifies the reader removes them.',
    verified: true,
  },
  {
    fixtureId: 'unsafe-schemes',
    epubcheckCode: 'RSC-032',
    scope: 'fixture',
    expectation: 'The data:text/html resource is removed before rendering.',
    rationale:
      'EPUBCheck requires an OPF fallback for the intentional data:text/html URL; this fixture verifies that the unsafe resource is removed.',
    verified: true,
  },
  {
    fixtureId: 'url-edge-cases',
    epubcheckCode: 'RSC-005',
    scope: 'fixture',
    expectation:
      'Malformed URL attributes are retained inertly or stripped without unsafe fetches.',
    rationale:
      'EPUBCheck rejects the newline-containing href as an invalid URI; the fixture deliberately exercises this boundary.',
    verified: true,
  },
  {
    fixtureId: 'url-edge-cases',
    epubcheckCode: 'RSC-006',
    scope: 'fixture',
    expectation: 'The scheme-relative image reference is blocked at network egress.',
    rationale:
      'EPUBCheck forbids the external image resource; the reader’s block-all external URL policy prevents fetching it.',
    verified: true,
  },
  {
    fixtureId: 'url-edge-cases',
    epubcheckCode: 'RSC-007',
    scope: 'fixture',
    expectation: 'Obfuscated scheme-like hrefs are never resolved as external resources.',
    rationale:
      'EPUBCheck resolves the encoded forms as missing package resources; the reader keeps them inert.',
    verified: true,
  },
  {
    fixtureId: 'url-edge-cases',
    epubcheckCode: 'RSC-020',
    scope: 'fixture',
    expectation: 'Backslash and whitespace URL forms stay inert.',
    rationale: 'EPUBCheck reports the backslash and embedded-whitespace URLs as invalid.',
    verified: true,
  },
  {
    fixtureId: 'url-edge-cases',
    epubcheckCode: 'RSC-026',
    scope: 'fixture',
    expectation: 'The backslash URL cannot escape the package container.',
    rationale:
      'EPUBCheck reports the malformed backslash URL as leaking outside the container; network egress remains blocked.',
    verified: true,
  },
  {
    fixtureId: 'remote-resources',
    epubcheckCode: 'RSC-006',
    scope: 'fixture',
    expectation: 'Absolute remote resource references are blocked; nothing is fetched.',
    rationale:
      'EPUBCheck rejects remote image references as outside the EPUB container; the reader’s default policy blocks external loads.',
    verified: true,
  },
];
