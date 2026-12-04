/**
 * Hazard/metadata-contradiction rule group for the EPUB accessibility rules.
 *
 * Kept out of `epub-accessibility-rules.ts` (ADR-278 shrink-only ratchet):
 * each rule group is a cohesive submodule; the main module orchestrates them
 * in `assessAccessibilityRules`.
 */
import type { AccessibilityMetadata, AccessibilitySpecRef } from './epub-accessibility-types';
import { makeEvidence, makeFinding, type RuleOutput } from './epub-accessibility-vocab';

export function checkHazardContradiction(
  spec: AccessibilitySpecRef,
  metadata: AccessibilityMetadata,
  output: RuleOutput,
): void {
  const hazards = metadata.hazards;
  if (hazards.includes('none') && hazards.some((hazard) => hazard !== 'none')) {
    const others = hazards.filter((hazard) => hazard !== 'none').join(', ');
    output.findings.push(
      makeFinding(
        'error',
        'hazard.contradiction',
        `Declared accessibilityHazard "none" contradicts the additionally declared hazards (${others}).`,
      ),
    );
    output.evidence.push(
      makeEvidence(
        spec,
        '§2.2',
        'hazard.contradiction',
        'fail',
        `Hazards: ${hazards.join(', ')}.`,
        'A publication cannot be hazard-free and declare hazards at the same time.',
      ),
    );
  }
}

export function checkSufficientModes(
  spec: AccessibilitySpecRef,
  metadata: AccessibilityMetadata,
  output: RuleOutput,
): void {
  const modes = metadata.accessModes ?? [];
  const sufficient = metadata.sufficientAccessModes ?? [];
  if (sufficient.length === 0) return;
  if (modes.length === 0) {
    output.findings.push(
      makeFinding(
        'info',
        'modes.sufficient.coverage',
        'accessModeSufficient is declared but no accessMode is declared, so the sufficient sets cannot be cross-checked.',
      ),
    );
    output.evidence.push(
      makeEvidence(
        spec,
        '§2.2',
        'modes.sufficient.coverage',
        'informational',
        'accessModeSufficient present, accessMode absent.',
        'Without accessMode, sufficient-set consistency cannot be verified.',
      ),
    );
    return;
  }
  for (const set of sufficient) {
    const tokens = set
      .split(';')
      .map((token) => token.trim())
      .filter(Boolean);
    if (tokens.length === 0) continue;
    const overlapping = tokens.some((token) => modes.includes(token));
    if (!overlapping) {
      output.findings.push(
        makeFinding(
          'warning',
          'modes.sufficient.coverage',
          `Declared accessModeSufficient set "${set}" does not reference any declared accessMode (${modes.join(', ')}).`,
        ),
      );
      output.evidence.push(
        makeEvidence(
          spec,
          '§2.2',
          'modes.sufficient.coverage',
          'fail',
          `Sufficient set "${set}" vs declared modes ${modes.join(', ')}.`,
          'A sufficient set should be composed of modes the content actually exposes.',
        ),
      );
    }
  }
}
