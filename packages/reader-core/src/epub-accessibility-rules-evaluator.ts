/**
 * Evaluator/certification rule group for the EPUB accessibility rules.
 *
 * Kept out of `epub-accessibility-rules.ts` (ADR-278 shrink-only ratchet):
 * each rule group is a cohesive submodule; the main module orchestrates them
 * in `assessAccessibilityRules`.
 */
import { testBounded } from '@do-epub-studio/shared';
import type {
  AccessibilityMetadata,
  AccessibilityRuleContext,
  AccessibilitySpecRef,
  AccessibilitySpecProfile,
} from './epub-accessibility-types';
import {
  EMAIL_RE,
  isDeclared,
  ISO8601_DATE_RE,
  makeEvidence,
  makeFinding,
  parseConformanceClaim,
  RELATIVE_HREF_RE,
  type RuleOutput,
} from './epub-accessibility-vocab';

export function checkEvaluator(
  profile: AccessibilitySpecProfile,
  spec: AccessibilitySpecRef,
  metadata: AccessibilityMetadata,
  context: AccessibilityRuleContext,
  output: RuleOutput,
): void {
  const hasFullClaim = (metadata.conformanceClaims ?? []).some(
    (claim) => parseConformanceClaim(claim).kind === 'full',
  );

  if (metadata.certifiedBy && !hasFullClaim) {
    output.findings.push(
      makeFinding(
        'warning',
        'evaluator.certifiedBy.target',
        'a11y:certifiedBy is declared without a full §3.5.2 conformance claim to certify.',
      ),
    );
    output.evidence.push(
      makeEvidence(
        spec,
        '§3.5.3.2',
        'evaluator.certifiedBy.target',
        'fail',
        `Evaluator "${metadata.certifiedBy}" declared; no full conformance claim present.`,
        'An evaluator statement should accompany a conformance claim.',
      ),
    );
  }

  const orphanProps: Array<[keyof AccessibilityMetadata, string, string]> = [
    ['certifierCredential', 'a11y:certifierCredential', '§3.5.3.4'],
    ['certifierReport', 'a11y:certifierReport', '§3.5.3.5'],
    ['evaluationDates', 'dcterms:date', '§3.5.3.3'],
  ];
  for (const [prop, label, clause] of orphanProps) {
    if (isDeclared(metadata, prop) && !metadata.certifiedBy) {
      output.findings.push(
        makeFinding(
          'warning',
          'evaluator.orphan',
          `${label} is declared without an a11y:certifiedBy evaluator.`,
        ),
      );
      output.evidence.push(
        makeEvidence(
          spec,
          clause,
          'evaluator.orphan',
          'fail',
          `${label} present without certifiedBy.`,
          'Evaluator-specific properties require an evaluator statement.',
        ),
      );
    }
  }

  for (const date of metadata.evaluationDates ?? []) {
    if (!testBounded(ISO8601_DATE_RE, date, 64)) {
      output.findings.push(
        makeFinding(
          'warning',
          'evaluator.date.format',
          `Evaluation date "${date}" is not an ISO 8601 date (§3.5.3.3).`,
        ),
      );
      output.evidence.push(
        makeEvidence(
          spec,
          '§3.5.3.3',
          'evaluator.date.format',
          'fail',
          `Evaluation date "${date}".`,
          'The spec requires ISO 8601 conformant date strings when a date is present.',
        ),
      );
    }
  }

  const resources = new Set([...(context.resources ?? []), ...(context.spinePaths ?? [])]);
  for (const href of metadata.certifierReportHrefs ?? []) {
    if (testBounded(RELATIVE_HREF_RE, href, 2048)) {
      const normalized = href.split('#')[0]?.replace(/^\/+/, '');
      if (normalized && !resources.has(normalized)) {
        output.findings.push(
          makeFinding(
            'warning',
            'evaluator.report.resource',
            `Evaluator report "${href}" is a local path but does not resolve to a manifest or spine resource.`,
            href,
            normalized,
          ),
        );
        output.evidence.push(
          makeEvidence(
            spec,
            '§3.5.3.5',
            'evaluator.report.resource',
            'fail',
            `Local report href "${href}" not found among ${resources.size} package resources.`,
            'Local report links should resolve to packaged resources.',
          ),
        );
      }
    }
  }

  if (profile === '1.2-draft' && metadata.certifiedBy) {
    output.findings.push(
      makeFinding(
        'info',
        'certification.draft.noCertification',
        'EPUB Accessibility 1.2 is a Candidate Recommendation Draft; evaluator metadata is reported as experimental and carries no certification.',
      ),
    );
    output.evidence.push(
      makeEvidence(
        spec,
        '§3.5.3.2',
        'certification.draft.noCertification',
        'informational',
        'Evaluator metadata present under the 1.2-draft profile.',
        'Draft conformance cannot be certified; certification is only meaningful for stable recommendations.',
      ),
    );
  }

  if (profile === '1.1' && metadata.contactEmail) {
    output.findings.push(
      makeFinding(
        'warning',
        'claim.vocab.12only',
        'a11y:contactEmail is an EPUB Accessibility 1.2 property (issue 2702) and is not part of the 1.1 vocabulary.',
      ),
    );
    output.evidence.push(
      makeEvidence(
        spec,
        '§2.2',
        'claim.vocab.12only',
        'fail',
        'a11y:contactEmail declared under the 1.1 profile.',
        '1.1 does not define contactEmail; treat it as an unknown property.',
      ),
    );
  } else if (metadata.contactEmail && !testBounded(EMAIL_RE, metadata.contactEmail, 256)) {
    output.findings.push(
      makeFinding(
        'warning',
        'claim.contactEmail.format',
        `a11y:contactEmail "${metadata.contactEmail}" does not look like an email address.`,
      ),
    );
    output.evidence.push(
      makeEvidence(
        spec,
        '§B.3.1',
        'claim.contactEmail.format',
        'fail',
        `contactEmail "${metadata.contactEmail}".`,
        'contactEmail should be a valid email address.',
      ),
    );
  }
}
