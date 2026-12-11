# Workflow Reference

> Detailed workflow procedures referenced by AGENTS.md. Read this for step-by-step execution details.

## Full Verification Sequence

**Execute before every commit, in order:**

### 1. Load Instructions, Skills, and Learnings

Read root and scoped `AGENTS.md` plus relevant `agents-docs/LEARNINGS.md`.
Run `node scripts/harness/select.mjs --explain`, read every selected skill
before editing, and repeat selection when changed paths expand. The `learn`
skill is not a shell command; load and run it after non-trivial work.

### 2. Run Quality Gate

```bash
./scripts/quality_gate.sh
```

The quality gate blocks on warnings as well as errors. Exit 0 with emitted diagnostics is not green; pre-existing findings count.

### Scoped Fast Commands

For faster iteration, use these scoped commands during the "Fix Loop" before running the full quality gate:

- **Fast Verification:** `pnpm verify:fast` (lint + typecheck + subset of critical tests)
- **Scoped Tests:** `pnpm --filter <package-name> test`
- **Smoke Tests:** `pnpm test:e2e:smoke`
- **Coverage:** `pnpm test:coverage`
- **Workflow Lint:** `pnpm lint:workflows`
- **Benchmarks:** `pnpm bench`

> **Note:** While fast commands speed up development, `./scripts/quality_gate.sh` is still **REQUIRED** to exit 0 before any commit or PR submission.

### Recorded do-harness Verification

Use the configured sensor pack; do not hand-maintain its command list:

```bash
DO_HARNESS_AUTO_REPORT=off do-harness explain --set feedback --changed
DO_HARNESS_AUTO_REPORT=off do-harness verify --set feedback --changed --record
DO_HARNESS_AUTO_REPORT=off do-harness verify --set verification --changed --strict --record
DO_HARNESS_AUTO_REPORT=off do-harness status --set verification
```

`--changed` is working-tree-only; use `--since origin/main` after commit to
cover the branch. A skipped or empty sensor set is not evidence.

Checks executed (in order):

1. `check-harness-version.mjs` — installed `do-harness` matches `.do-harness-version`
2. `validate-git-hooks.sh` — detects global hooks overriding local
3. `validate-workflows.sh` — actionlint + zizmor (medium+) on `.github/workflows`
4. `validate-skills.sh` — skill symlinks intact
5. `check-agent-sync.mjs` — per-model adapter drift
6. `check-app-identity.mjs` — app identity and version governance (ADR-104)
7. Documentation and index phases (`scripts/lib/quality_gate_docs.sh`): ADR index, plan references, 500-line source cap, Prettier `format:check`, coverage-threshold parity, gate-parity manifest, SKILL.md format, skill links, skills-catalog freshness
8. `lint` → `typecheck` → `test:coverage` → `test:e2e:smoke` → `build` (TypeScript path)
9. markdownlint (when installed)
10. `run-impeccable.sh` — design detector (warnings unless `IMPECCABLE_REQUIRED=1`)
11. `dead-code-check.sh` — dead code and circular dependencies

Exit 0 = all required phases ran and passed. Exit 2 = failures. Exit 3 = passed
with `SKIP_*` phases omitted — **not** a passing gate for commits.

### 3. Fix Loop

When quality gate fails:

```bash
# Read error output, fix issues, then:
./scripts/quality_gate.sh

# Repeat until exit 0
```

**Rules:**

- Fix every error and warning, including pre-existing/unrelated findings across the full output; scope and ownership are not exemptions.
- Load the matching skill and repair root causes. Never suppress warnings, weaken or skip sensors, or retry to mask nondeterminism.
- Rerun the failing sensor and affected callers, then recorded do-harness verification and the full quality gate until clean.
- Never use `--no-verify`; `SKIP_*` is local iteration only and is not evidence. `QUALITY_GATE_NO_SMOKE=1` is valid only in its documented CI environment, never to hide a real failure.

### 4. Skill-Based Remediation

Match the issue type to the correct skill:

| Issue                                 | Skill                           | Action                                                 |
| ------------------------------------- | ------------------------------- | ------------------------------------------------------ |
| Lint, warnings, pre-existing findings | matching domain skill           | Fix every root cause; verify sensor and callers        |
| Code smells                           | `code-quality`                  | Fix at source; keep repair minimal                     |
| Cross-file issues                     | `code-review-assistant`         | Diagnose and resolve, not report only                  |
| Shell errors                          | `shell-script-quality`          | ShellCheck + BATS, fix all findings                    |
| Security flaws                        | `security-code-auditor`         | Audit, then implement the repair with its domain skill |
| Architecture trade-offs               | `triz-analysis` → `triz-solver` | Resolve design before implementation                   |
| Generic UI text                       | `anti-ai-slop`                  | Humanize copy and verify all locales                   |

### 5. External Blockers

Actionable findings are never deferred to `KNOWN-ISSUES.md` or a follow-up
plan. If a genuine external dependency/access failure prevents resolution,
stop and report the exact command, output, and needed access. Do not claim
completion, commit, or merge. Plans/ADRs record durable decisions, not
exceptions to a failing gate.

### 6. Atomic Commit

```bash
# Full workflow (includes all verification)
./scripts/atomic-commit/run.sh --message "type(scope): description" --body "WHY"

# Dry-run only
./scripts/atomic-commit/run.sh --dry-run
```

### 7. Capture Learnings (Mandatory)

After every non-trivial change — before opening the PR:

1. Load the `learn` skill and extract non-obvious discoveries from the work
   just completed (see [Post-Task Learning](#post-task-learning) for what
   qualifies).
2. File each learning in its scoped location (project-wide →
   `agents-docs/LEARNINGS.md`; script → `scripts/AGENTS.md`; skill →
   `.agents/skills/<name>/AGENTS.md`).
3. Include the learnings in the same PR that produced them. If there is
   genuinely nothing non-obvious, state "no new learnings" in the PR
   description — silence is not a valid skip.

A PR is not complete until this step is done (AGENTS.md Tier 2 #12).

---

## Pre-Existing Issue Resolution

Fix every surfaced failure and warning, even if it predates the patch or is
outside its files. This includes lint, typecheck, tests, builds, security,
docs, configuration, CI, and review findings.

Collect the full output → select/load the relevant skills → fix all root
causes → rerun failed sensors and affected callers → run recorded do-harness
verification and `./scripts/quality_gate.sh`. Continue until clean. A true
external blocker is unresolved and blocks completion, commit, and merge.

## Atomic Commit Workflow

Review `git status --short` and `git diff -- <explicit paths>`. Use the session's
selective commit facility when available; otherwise stage only paths you own
and verified. Never use `git add .` or `git add -A`.

```bash
git add path/to/changed-file.ts
./scripts/atomic-commit/run.sh --message "type(scope): description" --body "WHY"
git push -u origin HEAD
```

**Atomic commit phases:**

| Phase      | Script                 | Purpose                                   |
| ---------- | ---------------------- | ----------------------------------------- |
| PRE_COMMIT | `validate.sh`          | Quality gate + secret scan + branch check |
| COMMIT     | `commit.sh`            | Conventional commit creation              |
| PRE_PUSH   | `push.sh --check-only` | Conflict detection                        |
| PUSH       | `push.sh`              | Push to origin                            |
| PR_CREATE  | `create-pr.sh`         | GitHub PR creation                        |
| VERIFY     | `verify.sh`            | CI check wait with timeout                |

**Rollback on failure:**

- Commit failure → reset soft HEAD~1
- Push failure → force push rollback
- PR failure → close PR, rollback push, rollback commit

---

## Post-Task Learning

> Mandatory per AGENTS.md Tier 2 #12 — see Step 7 of the Full Verification
> Sequence for where this runs in the commit flow.

After non-trivial work, capture non-obvious discoveries:

1. **Run the `learn` skill** - extracts insights automatically
2. **Capture only**: hidden file relationships, surprising execution behavior, undocumented commands, fragile config, files that must change together
3. **Never write**: obvious facts, duplicates, verbose explanations, session-specific notes
4. **Scoping**: project-wide → `agents-docs/LEARNINGS.md`; script-specific → `scripts/AGENTS.md`; skill-specific → `.agents/skills/<name>/AGENTS.md`

---

## No Escape Hatches

This project enforces **zero bypass** of quality gates:

| Variable/Flag                     | Status         | Note                     |
| --------------------------------- | -------------- | ------------------------ |
| `SKIP_TESTS`                      | Does not exist | Tests always run         |
| `--skip-ci`                       | Does not exist | CI always verified       |
| `ATOMIC_COMMIT_SKIP_QUALITY_GATE` | Does not exist | Quality gate mandatory   |
| `--no-rollback`                   | Does not exist | Rollback always executes |
| `SKIP_GLOBAL_HOOKS_CHECK`         | Does not exist | Git hooks always checked |
| `--no-verify`                     | Forbidden      | Never use this           |

If a check fails, fix the root cause. Do not silence it.
