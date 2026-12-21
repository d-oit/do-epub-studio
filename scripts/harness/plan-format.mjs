/**
 * Text formatting and evidence serialization for do-harness selection plans
 * (issue #1653). Split out of engine.mjs to restore headroom under the
 * 500-line cap; engine.mjs re-exports these names so existing importers
 * (select.mjs, scripts/__tests__/harness-select.test.mjs) are unchanged.
 */

export const DISCLAIMER =
  'FAST/SUBSET FEEDBACK — NOT full release verification. Only the listed commands ran or are planned. ' +
  'Run ./scripts/quality_gate.sh and let the CI Full Quality Gate pass before claiming release verification.';

export function formatText(plan) {
  const lines = [];
  const bar = '-'.repeat(72);
  lines.push(bar);
  lines.push('do-harness selection plan');
  lines.push(bar);
  lines.push(`changed paths (${plan.changedPaths.length}):`);
  for (const p of plan.changedPaths) lines.push(`  ${p}`);
  lines.push('');
  lines.push(`selected profiles (${plan.selection.profiles.length}):`);
  for (const p of plan.selection.profiles) {
    lines.push(`  ${p.id} — ${p.label}`);
    lines.push(`      reasons: ${p.reasons.join(', ')}`);
  }
  lines.push('');
  lines.push(`selected skills (${plan.selection.skills.length}):`);
  for (const s of plan.selection.skills)
    lines.push(`  ${s.id} [${s.profile}]${s.why ? ` — ${s.why}` : ''}`);
  lines.push('');
  lines.push(`selected sensors (${plan.selection.sensors.length}):`);
  for (const s of plan.selection.sensors) {
    lines.push(`  ${s.id} [${s.profile}] ${s.command.join(' ')}`);
  }
  lines.push('');
  lines.push(`gate checks (${plan.selection.gateChecks.length}):`);
  for (const g of plan.selection.gateChecks)
    lines.push(`  ${g.id} [${g.profile}] ${g.command.join(' ')}`);
  if (plan.selection.dependencies.length) {
    lines.push('');
    lines.push(`dependencies applied (${plan.selection.dependencies.length}):`);
    for (const d of plan.selection.dependencies) {
      lines.push(`  ${d.id} -> ${d.targets.join(', ')} (matched by: ${d.matchedBy.join(', ')})`);
    }
  }
  if (plan.selection.releaseGapChecks.length) {
    lines.push('');
    lines.push(`release gap checks added: ${plan.selection.releaseGapChecks.join(', ')}`);
  }
  lines.push('');
  lines.push(`skipped sensors (${plan.skipped.length}):`);
  for (const s of plan.skipped) lines.push(`  ${s.id} — ${s.reason}`);
  lines.push('');
  if (plan.unmatched.length > 0) {
    lines.push(`unmatched changed paths (${plan.unmatched.length}):`);
    for (const u of plan.unmatched) {
      if (u.executable) {
        lines.push(
          `  ${u.path} — UNMATCHED SOURCE PATH: no profile covers this file, so no verification is planned for it. Extend scripts/harness/profiles.json (paths/dependencies) or verify it manually.`,
        );
      } else {
        lines.push(`  ${u.path} — no profile matches (non-source path; informational)`);
      }
    }
    lines.push('');
  }
  lines.push(`commands (${plan.commands.length}):`);
  for (const c of plan.commands) lines.push(`  ${c.join(' ')}`);
  lines.push('');
  lines.push(`verification level: ${plan.verificationLevel}`);
  if (plan.disclaimer) lines.push(`disclaimer: ${plan.disclaimer}`);
  return lines.join('\n');
}

export function evidenceFromPlan(
  plan,
  { root, results = [], artifacts = [], gitHead, guideBytes, guideBytesTotal } = {},
) {
  return {
    kind: 'do-harness-select',
    version: 1,
    changedPaths: plan.changedPaths,
    selection: plan.selection,
    skipped: plan.skipped,
    unmatched: plan.unmatched,
    commands: plan.commands,
    results,
    artifacts,
    verificationLevel: plan.verificationLevel,
    disclaimer: plan.disclaimer,
    ...(guideBytes ? { guideBytes, guideBytesTotal } : {}),
    env: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      repoRoot: root,
      timestamp: new Date().toISOString(),
      ...(gitHead ? { gitHead } : {}),
    },
  };
}
