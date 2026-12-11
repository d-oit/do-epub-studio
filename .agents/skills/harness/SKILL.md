---
name: harness
description: >
  Map the harness-engineering feedforward guides and feedback sensors, and run
  the self-correction protocol when a computational sensor fires. Use when a
  sensor fails (typecheck, lint, unit test, build, or release gate), before
  making code changes, or when setting up agent context for a new task.
  Triggers: "harness", "sensor fire", "CI failure", "self-correction", "swarm".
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
| Task decomposition | `.agents/skills/task-decomposition` | Break work into atomic, executable goals |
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
- `DO_HARNESS_AUTO_REPORT=off do-harness verify --set <set> --since origin/main [--changed] --strict --record`
  — run committed changes plus any working-tree changes; `--changed` alone
  selects only the current working tree.
- `DO_HARNESS_AUTO_REPORT=off do-harness status --set <set>` — evidence
  freshness without re-running.

The exact version is `.do-harness-version` (`v0.4.6`); CI and
`scripts/check-harness-version.mjs` compare the binary's JSON identity to it.
For local installation, use the release-matched checksum-verifying installer:

```bash
version="$(cat .do-harness-version)"
curl -fsSL "https://raw.githubusercontent.com/d-o-hub/do-harness/${version}/scripts/install.sh" \
  | sh -s -- --version "$version"
DO_HARNESS_AUTO_REPORT=off do-harness init-db
```

If the state store reports a schema newer than the pinned binary, preserve
`.do-harness/agent_state.db`; never reset or downgrade it. Run pinned
verification in a fresh isolated worktree/root, or explicitly upgrade
`.do-harness-version` together with its CI and documentation checks. Do not
claim verification from a newer unpinned binary.

Git hooks are the repo's own `scripts/hooks/*`: `do-harness hook install`
stays forbidden (ADR-246), and the quality gate plus CI remain the
merge-blocking source of truth.

## Complete Agent Workflow

1. **Inspect:** read root/scoped `AGENTS.md`, the task/plan, and relevant learnings.
2. **Select skills + sensors:** run `node scripts/harness/select.mjs --explain`; read every selected skill before editing and reselect when paths change. Load any mandatory domain skill even if selection misses it.
3. **Implement:** use small, correct slices and assign non-overlapping files to parallel agents.
4. **Run:** execute `node scripts/harness/select.mjs --run --json`; inspect `DO_HARNESS_AUTO_REPORT=off do-harness explain --set verification --changed`.
5. **Fix every finding:** all errors and warnings—including pre-existing/unrelated diagnostics—are actionable. Ownership and diff scope are not exemptions. Use the matching skill and fix the root cause; never suppress, skip, or weaken a sensor.
6. **Verify:** rerun the failed sensor and affected callers, then recorded `feedback`, strict recorded `verification`, `status`, and `./scripts/quality_gate.sh`; continue until all required checks are green.
7. **Report:** include selected skills/sensors, exact commands and exit codes, and recorded evidence. A genuine external blocker means stop; do not claim completion, commit, or merge.

For CI, `scripts/atomic-commit/verify.sh` exit `1` is a failure to fix; exit
`2` is inconclusive and must be diagnosed, not retried unchanged. The
never-`git add -A` staging rule is in `scripts/AGENTS.md` § "CI self-fix loop".

## Repeated Failure Policy

Three consecutive failures require a strategy change, not abandonment. Stop
repeating the same patch; inspect the recorded error, load the domain skill,
and pursue a different root cause. Keep working until the actionable finding
is fixed. If an external/tooling blocker makes that impossible, report exact
evidence and leave the task incomplete; do not commit or merge.

Signatures live in `.do-harness/agent_state.db`: inspect with
`DO_HARNESS_AUTO_REPORT=off do-harness errors list`; clear only after fixing
the cause with `DO_HARNESS_AUTO_REPORT=off do-harness errors clear sensor:<name>`.

## Steering Loop

When any sensor fires repeatedly (>2 times in one sprint):
1. Identify the root cause category (maintainability / architecture / behaviour).
2. Update the corresponding feedforward guide to prevent recurrence.
3. If no guide exists, create one in `.agents/skills/` with the
   `skill-creator` skill, or start a skill scaffold from recorded sensor
   strikes: `DO_HARNESS_AUTO_REPORT=off do-harness distill --from-strikes --skill <name> [--min-strikes N]`
   uses the default fail-fast strike threshold unless overridden; `--task <ID>`
   scopes the strike lookup. `--from-trace <ID>` remains the alternative and
   requires a resolved-fix trace ID. Review the generated skill before use.
4. The loop closes: sensors fire -> guides update -> sensors fire less.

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
- Fix every actionable finding the sensor reports, including pre-existing/unrelated issues; keep each root-cause change minimal rather than using scope as a reason to leave a failure.
- An empty sensor suite passes vacuously; that is not evidence.
- **Deploy-platform limits are not bundler limits**: vite will happily emit a 25.6 MiB wasm that Cloudflare Pages rejects at upload (>25 MiB/file) *after* every local gate is green — SW `globIgnores` excludes the precache, never the upload. The sensor is `check-bundle-budget.mjs`'s all-files platform-cap walk (quality gate + bundle-size CI); fix at emit time (vite `generateBundle` drop), never by weakening the sensor.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "The verify pass exited 0, so that's my evidence." | An empty or unconfigured sensor suite passes vacuously (the generic pack ships zero sensors); only a recorded run of real `[[sensors]]` from `do-harness.toml` is evidence. |
| "I'll paste the sensor list into the doc so nobody has to run the CLI." | `do-harness.toml` is the single source of truth — a copied list drifts; query it with `DO_HARNESS_AUTO_REPORT=off do-harness list` / `explain --set verification`. |
| "I'll just run `do-harness hook install` to get the hooks." | Forbidden by ADR-246; hooks are the repo's own `scripts/hooks/*`. |
| "Same subtask failed twice, third try will land." | Three failures require a different diagnosis and fix strategy; they never waive the sensor or permit an incomplete task to be reported as done. |
| "Every local gate is green, so the bundle is deployable." | Cloudflare Pages rejects >25 MiB files *after* local gates pass; only `check-bundle-budget.mjs`'s platform-cap walk sees it. |

## Red Flags

- [ ] A sensor run reported as evidence when no `[[sensors]]` are configured or the run was unrecorded (`--record` absent).
- [ ] A third sensor failure treated as permission to abandon an actionable issue, or any unresolved issue reported as complete.
- [ ] A guide edited to quiet a sensor fire while `do-harness.toml` / the sensor itself stays untouched.
- [ ] Swarm handoff accepted from an empty agent result (treated as success instead of a failed handoff).
- [ ] Weakening `check-bundle-budget.mjs` or the platform-cap check instead of dropping the artifact at emit time.
