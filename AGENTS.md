# AGENTS.md

**Single source of truth for all AI coding agents.** Read ALL sections before starting work.

---

## Named Constants

```bash
# File size limits
readonly MAX_LINES_PER_SOURCE_FILE=500
readonly MAX_LINES_PER_SKILL_MD=250
readonly MAX_LINES_AGENTS_MD=200
readonly MAX_BYTES_AGENTS_MD=14336

# Git/PR configuration
readonly MAX_COMMIT_SUBJECT_LENGTH=72
readonly MAX_PR_TITLE_LENGTH=72
```

`MAX_BYTES_AGENTS_MD` is the agreed 14 KiB byte budget for this guide, measured by `scripts/check-agent-sync.mjs` over every line.

---

## Startup Sequence

1. Fetch and integrate latest `main`: `git fetch origin main && git rebase origin/main`. Work only on feature branches; NEVER commit to `main` directly.
2. Run `node scripts/harness/select.mjs --changed <paths> --explain` and read every selected skill before editing; reselect as paths expand. `agents-docs/HARNESS-WORKFLOW.md` is the single authoritative workflow; this file is the concise summary and must not duplicate it.
3. Stage explicitly by path (never `git add -A` / `git add .`; unstage anything not the task's). Commit with `./scripts/atomic-commit/run.sh` (Key Commands) — safe with unrelated uncommitted changes (autostash); rollback undoes only the just-made commit.
4. Push ordinary updates with `git push -u origin <branch>`. Rewritten branches require the TIER 1 lease flow.

---

## TIER 1 — CRITICAL (Must Follow)

**NEVER ignore these rules. Violations cause security incidents or data loss.**

- **MUST rebase onto `main` before merging a PR.** If `gh pr view <N> --json mergeStateStatus` returns `BEHIND`, fetch and rebase in the worktree. **NEVER use `gh pr merge --auto`** — merge manually only after all CI checks pass, all review threads are resolved, and `mergeStateStatus: CLEAN`.
- **Push rule (lease flow).** Ordinary updates: `git push -u origin <branch>`. For an authorized rewritten branch: verify the worktree branch matches the PR head (`git branch --show-current` + `gh pr view <N> --json headRefName`), then push with an explicit expected-remote-SHA lease, e.g. `git push --force-with-lease=<branch>:<expected-remote-sha> --force-if-includes origin <branch>`. If the remote head moved, STOP and reconcile manually — **never automatically retry a rejected lease**.
- **MUST resolve ALL review threads before merging** (`required_review_thread_resolution: true`). Fix real issues in code; resolve false-positive bot findings (e.g. OwlWatch flagging plan documents as live code) via the `resolveReviewThread` mutation with a justification comment.
- **NEVER leak secrets, tokens, or credentials in code.** Use `.dev.vars` for local only. Follow the disclosure process in `SECURITY.md` for any vulnerability — never a public issue first.
- **MUST adhere to the compensating controls and security decisions in `docs/security-posture.md` when modifying auth or resource loading.**
- **MUST distinguish CLI authentication from operation capability** before declaring deployment access blocked: verify identity (`wrangler whoami`), inspect installed help for the exact operation, and honor repo-specific preflight gates (Wrangler OAuth does not replace Cloudflare's explicit token + account-ID requirement). Never request secrets in chat. Diagnostics: `docs/runbooks/infrastructure-setup.md`.
- **NEVER expose R2 file URLs to clients** — use signed URLs via Workers.
- **NEVER skip tests for core permission, sync, or auth flows.** MUST revoke sessions immediately on grant change. MUST use Argon2id for password hashing (never bcrypt/scrypt). MUST use multi-signal locators (CFI + text + chapter) for annotations per ADR-006.
- **MUST emit traceId on every Worker request and critical UI action**, BEFORE the path-length guard so observability survives 414s.
- **MUST guard every regex against untrusted input** using `matchBounded` / `testBounded` from `@do-epub-studio/shared` per ADR-034.
- **NEVER delete .gitignore files.** Binary/test fixtures are generated via scripts, not tracked.
- **MUST apply parser timeouts to EPUB content parsing.** MUST test security headers (HSTS, CSP defaults) on all responses; CSP is never overridden on static file responses.
- **MUST use semantic design tokens (`text-foreground`, `bg-background`, …) from `globals.css`** for all UI components, per ADR-063.
- **MUST pass Codacy Static Code Analysis before merge.** Fix new findings in code; suppressions are last-resort with inline justification. Local ESLint does not cover root-level configs — always re-check `gh pr checks` after pushing. Engine names in `.codacy.yml` must be current (e.g. `eslint-8`). See `.agents/skills/codacy/SKILL.md`.
- **MUST use static imports over `readFileSync` for repo-bundled assets** (Vite `import x from './file.json'`; Node `path.join(__dirname, 'literal')`) — the `new URL(..., import.meta.url)` pattern trips Codacy's path-traversal guard. See `.agents/skills/security-code-auditor/SKILL.md` § "File-System Path Patterns".
- **NEVER approve pnpm build scripts without review.** `onnxruntime-node` stays in pnpm's ignored-builds; approving runs arbitrary install-time code.
- **NEVER let a file larger than 25 MiB reach `apps/web/dist`** — Cloudflare Pages rejects any single file >25 MiB. Enforced by `scripts/check-bundle-budget.mjs` (`.performance-budgets.json → platformLimits`) and the vite asset drop; onnxruntime-web's wasm loads from ORT's version-pinned CDN at runtime (GOAP-273/#1188). Incident history: `docs/performance-budgets.md`.

**Resolve every actionable issue** surfaced by reading, editing, analysis, lint, typecheck, tests, security scans, reviews, or CI — including pre-existing and unrelated findings anywhere in the repository. Fix root causes in the change set; scope and ownership are not exemptions. **Warnings count:** fix every warning even when its command exits 0. Never skip, suppress, weaken, or defer; rerun the failing sensor after the fix. **External blocker only:** if an issue is outside repository control and cannot be fixed safely, document exact evidence and leave the task incomplete and uncommitted — never present a plan, ADR, known-issue entry, or follow-up issue as resolution or permission to merge.

---

## TIER 2 — QUALITY GATES (Blocking)

**Run these before every commit. Failures block merge.**

1. **Run `./scripts/quality_gate.sh` before commit.** No exceptions.
2. **Validate workflows:** all GitHub Actions workflows MUST pass `./scripts/validate-workflows.sh` (actionlint + zizmor).
3. **Use `./scripts/atomic-commit/run.sh --message "type(scope): description" --body "WHY"`** — safe with unrelated uncommitted changes (autostash); rollback undoes only the just-made commit. **Never `git add -A`; never stage unrelated user changes** — stage explicit paths only. On a VERIFY failure (exit 1) follow the self-fix loop in `scripts/AGENTS.md` § "CI self-fix loop"; exit 2 is inconclusive — stop and diagnose manually instead of retrying.
4. **Coverage Thresholds:** enforce floors via `test:coverage`. The single source of truth is `coverage-thresholds.json`, imported by every `vitest.config.ts` and mirrored by `codecov.yml` (Codecov gates line coverage only — Vitest is the sole enforcer of function floors; never present Codecov as enforcing them). Never hand-type threshold numbers; `bash scripts/validate-coverage-parity.sh` fails on any drift. Policy: `plans/282-adr-coverage-thresholds-source-of-truth.md`.
5. **Validate commit message:** `type(scope): description`, max 72 chars (`./scripts/validate-commit-message.sh`).
6. **NEVER ignore lint warnings, typecheck errors, or test failures.** Every package `lint` runs `eslint --max-warnings 0`, so a warning alone fails; `quality_gate.sh` also fails an exit-0 run that printed lint **or** build diagnostics. Run `turbo run lint` across ALL packages before committing — a root `eslint.config.js` change affects every package. A disabled lint rule needs an inline justification. ESLint flat-config pitfalls (plugin scoping, `require-await`): `docs/coding-guide.md` § "ESLint configuration rules".
7. **If a lint rule is disabled, add an inline comment explaining why** (flat-config details in the reference above).
8. **MUST load `goap-agent` for any analysis, planning, or multi-step task.**
9. Plans/ADRs record durable decisions only; never defer actionable failures or warnings to plans, KNOWN-ISSUES, or follow-up issues. `KNOWN-ISSUES.md` is a reference mirror of monitor-tier items — never hand-edit it.
10. Releases MUST use the `release-management` skill — no manual tags or direct CHANGELOG edits. `release.yml` is the only tag writer.
11. CI MUST enforce the Lighthouse mobile preset with route-specific performance budgets for catalog, admin, auth, and offline routes.
12. **MUST run the `learn` skill after every non-trivial change**, recording non-obvious learnings in the same PR per `agents-docs/LEARNINGS.md` scoping (project-wide → `LEARNINGS.md`, script → `scripts/AGENTS.md`, skill → skill `AGENTS.md`). A PR is not complete without recorded learnings or an explicit "none".
13. **NEVER run heavy test suites concurrently** — two simultaneous vitest runs crash worker forks (phantom `Worker exited unexpectedly`). Serialize runs; `quality_gate.sh` self-locks. Before inference-heavy runs, check `free -m` shows ≥ ~2.8 GB available. Diagnosis recipes: `agents-docs/LEARNINGS.md`.

---

## TIER 3 — STYLE (Guidelines)

Non-blocking but reviewed.

- Max 500 LOC per source file. No hardcoded environment-specific URLs. No hardcoded dates — use `new Date().toISOString()`; never write literal dates in plans/documentation.
- No `any` unless justified and isolated. Zod for boundary validation, Zustand for state, Tailwind for styling. OKLCH color tokens.
- Vitest + Playwright with `pool: 'forks'` for test isolation. Enable View Transitions for page-to-page navigation. Enforce mutual exclusivity for reader side-panels (TOC, Settings, …).
- New UI strings land in all locales together: add the key to `apps/web/src/i18n/en.ts` **and** the 12 non-English locale files in the same change — typecheck fails until every file has it; parity tests gate key-set equality, non-empty values, and `{count}` interpolation (`{other}` params are free).

---

## TIER 4 — REFERENCE

- **Architecture & TRIZ:** `docs/coding-guide.md`, `plans/archive/001-006` (TRIZ + architecture decisions)
- **Skills & learnings:** `ls .agents/skills/`, `agents-docs/AVAILABLE_SKILLS.md`, `agents-docs/LEARNINGS.md`
- **GOAP + ADR pattern:** `plans/archive/020-goap-sprint-141.md`, `plans/archive/024-adr-warning-management.md`

---

## Process Modes

Pick the mode before starting work. The mode changes the depth of the plan, never the rules: every TIER 1/TIER 2 rule, the required skill loads (Tier 2 #8), callsite inspection, and the Compliance Self-Check apply in both modes.

- **Light** — contained, low-risk, single-area work (one file or one callsite; no state/schema/auth surface). Load the matching skill, inspect every callsite touched, run targeted verification. No separate todo list or GOAP plan; Tier 1 issue-resolution still applies.
- **Full** — multi-file, cross-package, state/schema, security, or plan work. Required: explicit sequencing plus a tracked todo list, and runtime evidence behind every claim. When unsure use Full; escalate Light → Full the moment the change reaches a shared callsite, a permission/auth path, or a second package.

---

## Compliance Self-Check

Run before finalizing ANY response:

- [ ] Did I read ALL of AGENTS.md (not just the first half)?
- [ ] Did I fetch and merge latest main before starting work?
- [ ] Did I check Named Constants for values I used?
- [ ] Did I verify no secrets/tokens in my output?
- [ ] Did I verify CLI identity and operation support before declaring deployment access blocked?
- [ ] Did I load `goap-agent` for analysis/planning tasks (Tier 2 #8)?
- [ ] Did I fix every actionable failure and warning across the repository, including pre-existing/unrelated, and rerun affected sensors?
- [ ] If an external blocker remains, did I capture exact evidence and leave the task incomplete/uncommitted?
- [ ] Did I run the quality gate before commit, use a feature branch, and keep the commit message ≤72 chars?
- [ ] Did I capture non-obvious learnings via the `learn` skill (Tier 2 #12)?

---

## Skills Reference

The skill catalog is generated — never hand-edit it and never copy it back into this file.

- **Catalog:** `agents-docs/AVAILABLE_SKILLS.md` (generated by `scripts/generate-available-skills.py` from `.agents/skills/*/SKILL.md`)
- **Discover:** `ls .agents/skills/` or `do-harness skills suggest --query "…"` — **authoring guide:** `agents-docs/SKILLS.md`

---

## Key Commands

```bash
# Environment: Node 22.13+ or Node 24.x, matching package.json and CI; other majors unsupported.

./scripts/quality_gate.sh                # Full gate (lint + typecheck + test + design)
SKIP_DESIGN=1 ./scripts/quality_gate.sh  # Skip impeccable detector
IMPECCABLE_REQUIRED=1 ./scripts/quality_gate.sh  # Design gate blocks on findings
./scripts/minimal_quality_gate.sh        # Fast gate (lint + typecheck only)
./scripts/health-check.sh                # Dev environment check
./scripts/generate-bundle-baseline.sh    # Bundle baseline (docs/performance-budgets.md)

./scripts/atomic-commit/run.sh --message "type(scope): description" --body "WHY"
./scripts/validate-commit-message.sh <file>

codacy pull-request gh d-oit do-epub-studio <PR> --output json
```

---

## Agent Completion Contract (do-harness)

Canonical path: `agents-docs/HARNESS-WORKFLOW.md` — it owns the exact command sequence. Before editing, run `node scripts/harness/select.mjs --changed <path> --explain`, read all selected skills, and reselect as paths expand; load mandatory task skills it misses.

Never accept empty sensors or weaken a sensor. Fix all actionable failures and warnings, including pre-existing/unrelated. After commit, repeat verification with `--since origin/main`. External blockers leave the task incomplete and uncommitted.

CI enforces this contract (ADR-1008): pinned strict/recorded verification, evidence checks, and artifact upload. See `llms.txt` / `llms-full.txt`.
