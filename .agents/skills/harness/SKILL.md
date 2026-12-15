---
version: "1.0.0"
name: harness
description: >
  Map do-harness feedforward guides, feedback sensors, and self-correction when a sensor fires. Not for general CI authoring (use cicd-pipeline).
category: workflow
allowed-tools: Read Write Edit Glob Grep Bash
license: MIT
metadata:
  version: "0.1.1"
  tags: harness sensors feedback feedforward self-correction quality
---
## Guides
See references/heuristics.md for distilled heuristics.

# Harness Skill

## What Is the Harness

Agent = Model + Harness. The harness is the system of feedforward guides (what to do before coding) and feedback sensors (what catches violations after coding).

- **Feedforward (guides):** context, constraints, conventions that prevent errors before they happen.
- **Feedback (sensors):** automated checks that fire after code changes, providing structured error output.

Two modes:
- **Computational:** deterministic checks (typecheck, lint, unit tests, repository gates) — always trust the output.
- **Inferential:** LLM-based guidance (skill docs, agent context) — direction, not commands.

## Feedforward Guides

| Guide | Path | Purpose |
|-------|------|---------|
| Agent contract | `AGENTS.md` | Operating invariants and quality gates |
| GOAP methodology | `.agents/skills/goap-agent` | Analyze → decompose → strategize → execute |
| Task decomposition | `.agents/skills/goap-agent/references/decomposition-patterns.md` | Break work into atomic, executable goals |
| Skill authoring | `.agents/skills/skill-creator` | Creating and pruning skills (anti-AI-slop) |
| Harness heuristics | `references/heuristics.md` | Heuristics distilled from resolved traces |
| Sensor pack | `do-harness.toml` | Single source of truth: sensors + signal sets |

## Feedback Sensors

`do-harness.toml` defines this repo's sensors and signal sets — ADR-246
requires every sensor to wrap the same command the quality gate and CI
run. Query the pack instead of copying a list here; a copied list drifts:

This repository uses `language = "generic"` with explicitly declared sensors;
do not infer its sensor list from another language pack.

- `DO_HARNESS_AUTO_REPORT=off do-harness list` — sensor names.
- `DO_HARNESS_AUTO_REPORT=off do-harness explain --set verification --since origin/main`
  — preview sensors selected by committed changes on a branch.
- `DO_HARNESS_AUTO_REPORT=off do-harness verify --set <set> --since origin/main --strict --record`
  — full strict evidence for committed changes plus the working tree.
- Use `--changed` for path-scoped feedback only. `status` has no path filter;
  for current green status, record the full strict set without `--changed` first.

The exact version is `.do-harness-version` (`v0.11.0`); CI and
`scripts/check-harness-version.mjs` compare the binary's JSON identity to it.
For local installation, use the release-matched checksum-verifying installer:

```bash
version="$(cat .do-harness-version)"
curl -fsSL "https://raw.githubusercontent.com/d-o-hub/do-harness/${version}/scripts/install.sh" \
  | sh -s -- --version "$version"
DO_HARNESS_AUTO_REPORT=off do-harness init-db
```

Git hooks are the repo's own `scripts/hooks/*`: `do-harness hook install`
stays forbidden (ADR-246), and the quality gate plus CI remain the
merge-blocking source of truth.

## Repository Agent Workflow

`agents-docs/HARNESS-WORKFLOW.md` is canonical. Inspect root/scoped
instructions, the task plan, and relevant learnings; collect the full changed
path set. Run `node scripts/harness/select.mjs --changed <path> --explain`,
read every selected skill before editing, load mandatory task skills the
profile misses, and reselect as the path set expands.

Run the selected sensors for the same paths. Every actionable error and
warning they surface—including pre-existing and unrelated findings—is in
scope. Fix root causes; never skip, suppress, weaken, or defer a finding. Do
not accept zero exit with diagnostics or empty/unconfigured sensors as green.
After a fix, rerun the failing sensor and affected callers. After repeated
failures, change the diagnostic strategy.

After edits, record pinned do-harness v0.11.0 `feedback` evidence with
`--changed`, then run strict `verification` without `--changed` so every
configured sensor has current evidence for `status`. Run
`./scripts/quality_gate.sh` and `./scripts/validate-workflows.sh` after that.
Capture commands, results, skips, and environment facts; run `learn` before
completion. If an external blocker prevents a fix or complete verification,
record exact evidence and leave the task incomplete/uncommitted.

## Self-Correction Protocol

When a computational sensor fires:
1. Read the full output, including warnings and diagnostics printed before an exit 0.
2. Identify the root cause and every actionable finding in the report.
3. Fix all findings in the current change; pre-existing/unrelated status is not an exemption.
4. Rerun the sensor and affected callers.
5. Continue until the sensor and callers are green; a plan or follow-up issue is not closure.
6. Capture non-obvious fixes with the `learn` skill.

At CI, `scripts/atomic-commit/verify.sh` exits `1` for failed checks and `2`
for inconclusive checks. Exit `1` requires diagnosis, root-cause fixes, local
verification, explicit-path staging, and a new check run. Exit `2` requires
manual diagnosis; do not claim green or complete until the evidence is current.
The canonical CI procedure is `scripts/AGENTS.md` § "CI self-fix loop".

## Repeated Failure Strategy

After three consecutive failures of the same subtask, stop repeating the same
approach—not the task. Inspect the error signature and full logs, revisit
assumptions, change the diagnostic/fix strategy, and continue until the issue
is fixed. Never clear strikes or mark the task complete to evade a failure.
If an external cause makes resolution impossible, capture exact evidence and
leave the task incomplete/uncommitted.

## Steering Loop

When a sensor fires repeatedly (>2 times in one sprint):
1. Identify the root-cause category (maintainability / architecture / behaviour).
2. Update the corresponding feedforward guide to prevent recurrence.
3. If no guide exists, create one with `skill-creator`; recorded signatures
   can scaffold it with `DO_HARNESS_AUTO_REPORT=off do-harness distill
   --from-strikes --skill <name> [--min-strikes N]`. `--task <ID>` scopes the
   lookup; `--from-trace <ID>` requires a resolved-fix trace. Review generated
   content; a strike threshold never stops issue remediation.
4. Close the loop: sensors fire -> guides improve -> sensors fire less.

## Swarm Handoff Protocol

Handoffs between parallel swarm agents are accepted only on computational evidence: the receiving agent verifies the expected artifacts exist (files, directories, DB rows), and the handing-off agent reports exact verification outputs (commands run, exit codes).

- An empty agent result means the work was not done — treat it as a failed handoff, not a success.
- On failed handoff: take over the work directly, record the pattern in this skill, and capture it with the `learn` skill.
- Parallel swarm agents must own non-overlapping file sets to avoid edit conflicts.
- Distill the failure pattern back into this skill so the sensor (empty-result handoff) fires less in the future.

## New-Repo Adoption (Dogfood Rule)

Using the harness in another codebase is proven, never assumed:

- `do-harness init` (rust pack) scaffolds a minimal cargo crate when no
  `Cargo.toml` exists, so `init && verify` exits 0 on a truly empty tree;
  existing crates are never touched, not even with `--force`.
- The generic pack ships zero sensors: its `verify` pass is vacuous until
  real `[[sensors]]` are configured — do not report it as evidence.
- The green/red paths are dogfooded by `crates/do-harness/tests/dogfood.rs`
  and CI (`init && verify` on a fresh temp workspace every push); re-prove
  with `DO_HARNESS_AUTO_REPORT=off do-harness verify --format json` in the consumer repo.

## Gotchas
- Never trust LLM self-assessment over a computational sensor's exit code.
- Fix every actionable issue or warning surfaced by the sensor and its callers; avoid speculative changes to unreported code.
- An empty sensor suite passes vacuously; that is not evidence.
- **Deploy-platform limits are not bundler limits**: vite will happily emit a 25.6 MiB wasm that Cloudflare Pages rejects at upload (>25 MiB/file) *after* every local gate is green — SW `globIgnores` excludes the precache, never the upload. The sensor is `check-bundle-budget.mjs`'s all-files platform-cap walk (quality gate + bundle-size CI); fix at emit time (vite `generateBundle` drop), never by weakening the sensor.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "The verify pass exited 0, so that's my evidence." | An empty or unconfigured sensor suite passes vacuously (the generic pack ships zero sensors); only a recorded run of real `[[sensors]]` from `do-harness.toml` is evidence. |
| "I'll paste the sensor list into the doc so nobody has to run the CLI." | `do-harness.toml` is the single source of truth — a copied list drifts; query it with `DO_HARNESS_AUTO_REPORT=off do-harness list` / `explain --set verification`. |
| "I'll just run `do-harness hook install` to get the hooks." | Forbidden by ADR-246; hooks are the repo's own `scripts/hooks/*`. |
| "The same subtask failed twice; third try will land." | After repeated failures, change the diagnostic strategy and keep resolving the issue; do not halt with a known actionable finding. |
| "Every local gate is green, so the bundle is deployable." | Cloudflare Pages rejects >25 MiB files *after* local gates pass; only `check-bundle-budget.mjs`'s platform-cap walk sees it. |

## Red Flags

- [ ] A sensor run reported as evidence when no `[[sensors]]` are configured or the run was unrecorded (`--record` absent).
- [ ] The same failing approach was repeated, or a surfaced actionable warning/failure was left open or deferred.
- [ ] A guide edited to quiet a sensor fire while `do-harness.toml` / the sensor itself stays untouched.
- [ ] Swarm handoff accepted from an empty agent result (treated as success instead of a failed handoff).
- [ ] Weakening `check-bundle-budget.mjs` or the platform-cap check instead of dropping the artifact at emit time.
