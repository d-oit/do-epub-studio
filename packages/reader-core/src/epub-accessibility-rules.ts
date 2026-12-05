/**
 * EPUB accessibility rule evaluation orchestrator.
 *
 * Rule groups live in cohesive submodules (ADR-278 shrink-only ratchet):
 * - `epub-accessibility-rules-hazard.ts` — hazard contradiction, sufficient modes
 * - `epub-accessibility-rules-features.ts` — nav/document feature verification
 * - `epub-accessibility-rules-evaluator.ts` — evaluator/certification rules
 *
 * This module owns the profile/vocabulary discovery checks and sequencing.
 */
import { checkDeadline } from '@do-epub-studio/shared';
import type {
  AccessibilityMetadata,
  AccessibilityRuleContext,
  AccessibilitySpecRef,
  AccessibilitySpecProfile,
} from './epub-accessibility-types';
import {
  ACCESS_MODE_VALUES,
  checkConformanceClaims,
  checkVocabularyValues,
  discoverCheck,
  FEATURE_VALUES,
  HAZARD_VALUES,
  type RuleOutput,
} from './epub-accessibility-vocab';
import { checkHazardContradiction, checkSufficientModes } from './epub-accessibility-rules-hazard';
import { checkEvaluator } from './epub-accessibility-rules-evaluator';
import { checkContentFeatures, checkFeatureNav } from './epub-accessibility-rules-features';

// Re-export the rule context so epub-accessibility-rules.ts keeps its public
// API unchanged (epub-accessibility.ts imports the type from here).
export type { AccessibilityRuleContext } from './epub-accessibility-types';

export function assessAccessibilityRules(
  profile: AccessibilitySpecProfile,
  spec: AccessibilitySpecRef,
  metadata: AccessibilityMetadata,
  context: AccessibilityRuleContext,
): RuleOutput {
  const output: RuleOutput = { findings: [], evidence: [] };

  const discovery: Array<{
    prop: keyof AccessibilityMetadata;
    label: string;
    requirement: 'MUST' | 'SHOULD';
  }> =
    profile === '1.1'
      ? [
          { prop: 'accessModes', label: 'accessMode', requirement: 'MUST' },
          { prop: 'sufficientAccessModes', label: 'accessModeSufficient', requirement: 'SHOULD' },
        ]
      : [
          { prop: 'sufficientAccessModes', label: 'accessModeSufficient', requirement: 'MUST' },
          { prop: 'accessModes', label: 'accessMode', requirement: 'SHOULD' },
        ];
  for (const item of discovery) {
    discoverCheck(spec, metadata, item.prop, item.label, item.requirement, output);
  }
  discoverCheck(spec, metadata, 'features', 'accessibilityFeature', 'MUST', output);
  discoverCheck(spec, metadata, 'hazards', 'accessibilityHazard', 'MUST', output);
  discoverCheck(spec, metadata, 'summary', 'accessibilitySummary', 'SHOULD', output);
  checkDeadline(context.deadline, 'accessibility-rules', context.timeoutMs, context.traceId);

  checkVocabularyValues(
    spec,
    metadata.accessModes ?? [],
    ACCESS_MODE_VALUES,
    'access mode',
    'modes.accessMode',
    '§2.2',
    output,
  );
  checkVocabularyValues(
    spec,
    metadata.hazards,
    HAZARD_VALUES,
    'hazard',
    'hazard.value',
    '§2.2',
    output,
  );
  checkVocabularyValues(
    spec,
    metadata.features,
    FEATURE_VALUES,
    'feature',
    'feature.value',
    '§2.2',
    output,
  );
  checkDeadline(context.deadline, 'accessibility-rules', context.timeoutMs, context.traceId);

  checkHazardContradiction(spec, metadata, output);
  checkSufficientModes(spec, metadata, output);
  checkConformanceClaims(profile, spec, metadata, output);
  checkDeadline(context.deadline, 'accessibility-rules', context.timeoutMs, context.traceId);

  checkFeatureNav(spec, metadata, context, output);
  checkEvaluator(profile, spec, metadata, context, output);
  checkContentFeatures(spec, metadata, output);
  checkDeadline(context.deadline, 'accessibility-rules', context.timeoutMs, context.traceId);

  return output;
}
