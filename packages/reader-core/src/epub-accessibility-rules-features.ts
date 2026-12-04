/**
 * Content-feature rule group for the EPUB accessibility rules (nav-document
 * verification + content-only feature notices).
 *
 * Kept out of `epub-accessibility-rules.ts` (ADR-278 shrink-only ratchet):
 * each rule group is a cohesive submodule; the main module orchestrates them
 * in `assessAccessibilityRules`.
 */
import { matchAllBounded } from '@do-epub-studio/shared';
import type { AccessibilityMetadata, AccessibilitySpecRef } from './epub-accessibility-types';
import { makeEvidence, makeFinding, type RuleOutput } from './epub-accessibility-vocab';
import type { AccessibilityRuleContext } from './epub-accessibility-types';

const MAX_CONTEXT_LEN = 1048576;

function navHasType(navXml: string, type: string): boolean {
  const re = new RegExp(`<nav\\b[^>]*\\bepub:type\\s*=\\s*"([^"]*)"`, 'gi');
  for (const m of matchAllBounded(re, navXml, MAX_CONTEXT_LEN)) {
    if (!m[1]) continue;
    if (m[1].split(/\s+/).includes(type)) {
      return true;
    }
  }
  return false;
}

export function checkFeatureNav(
  spec: AccessibilitySpecRef,
  metadata: AccessibilityMetadata,
  context: AccessibilityRuleContext,
  output: RuleOutput,
): void {
  const navXml = context.navXml;
  const navPath = context.navPath ?? 'nav.xhtml';
  const featureChecks: Array<{
    feature: string;
    type: string;
    clause: string;
    checkId: string;
  }> = [
    {
      feature: 'pageNavigation',
      type: 'page-list',
      clause: '§3.4.1.3.2',
      checkId: 'feature.pageNavigation.nav',
    },
    {
      feature: 'tableOfContents',
      type: 'toc',
      clause: '§3.4.1',
      checkId: 'feature.tableOfContents.nav',
    },
    {
      feature: 'landmarks',
      type: 'landmarks',
      clause: '§3.4.1',
      checkId: 'feature.landmarks.nav',
    },
    {
      feature: 'structuralNavigation',
      type: 'toc',
      clause: '§3.4.1',
      checkId: 'feature.structuralNavigation.nav',
    },
  ];

  for (const check of featureChecks) {
    if (!metadata.features.includes(check.feature)) continue;
    if (!navXml) {
      output.evidence.push(
        makeEvidence(
          spec,
          check.clause,
          check.checkId,
          'informational',
          `Declared feature "${check.feature}" could not be verified: no navigation document was available.`,
          'Navigation-document verification requires the EPUB nav document.',
        ),
      );
      continue;
    }
    const present = navHasType(navXml, check.type);
    if (!present) {
      output.findings.push(
        makeFinding(
          'error',
          check.checkId,
          `Declared feature "${check.feature}" requires a <nav epub:type="${check.type}"> in the navigation document (${check.clause}), but none was found.`,
          `#${check.type}`,
          navPath,
        ),
      );
    }
    output.evidence.push(
      makeEvidence(
        spec,
        check.clause,
        check.checkId,
        present ? 'pass' : 'fail',
        present
          ? `Navigation document declares <nav epub:type="${check.type}">.`
          : `Navigation document has no <nav epub:type="${check.type}">.`,
        'Checks only that the navigation apparatus exists, not its completeness.',
      ),
    );
  }
}

/** Content-based features that cannot be verified from metadata alone. */
const CONTENT_FEATURES: Readonly<Record<string, true>> = {
  alternativeText: true,
  audioDescription: true,
  braille: true,
  captions: true,
  chemML: true,
  describedMath: true,
  displayTransformability: true,
  highContrastDisplay: true,
  index: true,
  largePrint: true,
  latex: true,
  longDescription: true,
  mathML: true,
  printPageNumbers: true,
  rubyAnnotations: true,
  signLanguage: true,
  synchronizedAudioText: true,
  tactileGraphic: true,
  timingControl: true,
  transcript: true,
  ttmlMarkup: true,
  unlocked: true,
};

export function checkContentFeatures(
  spec: AccessibilitySpecRef,
  metadata: AccessibilityMetadata,
  output: RuleOutput,
): void {
  for (const feature of metadata.features) {
    if (!(feature in CONTENT_FEATURES)) continue;
    output.evidence.push(
      makeEvidence(
        spec,
        '§2.2',
        'feature.content.unsupported',
        'informational',
        `Declared feature "${feature}" requires content-level verification.`,
        'An automated metadata check cannot confirm this feature is implemented; review the content.',
      ),
    );
  }
}
