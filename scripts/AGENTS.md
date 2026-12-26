# scripts/ AGENTS.md

Guidance specific to authoring and testing scripts in `scripts/`.

## Preview demo provisioning

- Preview demo provisioning compares raw root and `env.production` resources with explicit `env.preview` D1/R2 bindings before migrations; merged config alone cannot prove isolation. Local Wrangler D1 parameters use mode-0600 temporary SQL files so bound password hashes never enter command arguments.

## BATS stub layering

- **Stub the lowest-level boundary, not the function under test.** A setup that stubs a high-level function (e.g. `verify_tag_commit`) silently replaces it in every test — lower-level tests then "pass" or "fail" against the stub, not the real logic (GOAP-270: tests 11–13 exercised a `return 0` setup stub instead of the real verifier). Stub the outermost boundary of the unit (network/IO edge, e.g. `resolve_tag_commit`) so per-function tests exercise real logic; override stubs per-test only when that test targets the stubbed seam itself.

- **Stub the clock (`date`), not `sleep`, when testing poll loops.** A bash `sleep` stub spawns a process per iteration; on fork-constrained runners the loop exhausts the fork budget and dies with exit 254 + `SHLVL (1000) too high` noise — a symptom that points at resource limits, not the test. Jump `date` a fixed step per call instead so the deadline/grace branch trips deterministically on the first poll (GOAP-272).

## atomic-commit never stages files

- **`scripts/atomic-commit/run.sh` requires a pre-staged tree**: `validate.sh` runs the full quality gate (lint/typecheck/coverage/build/smoke, plus knip/madge/impeccable) and only then lists the modified/untracked paths it will not commit, and `commit.sh` exits with `No staged changes to commit — Run 'git add <files>' first (this script does NOT auto-stage)`. An unstaged tree therefore costs a complete gate run before it stops. `git add` the intended files first, then run the orchestrator; it also refuses to start on `main`/`master`, so branch before invoking it.
- **Tree-hash handoff avoids double quality-gate execution (`#1536`)**: after `validate.sh` passes, `run.sh` passes `ATOMIC_COMMIT_VALIDATED_TREE=$(git write-tree)` into `commit.sh`. `scripts/hooks/pre-commit` skips its duplicate `quality_gate.sh` call ONLY when the current index `git write-tree` still matches verbatim — if framework hooks rewrite and re-stage any file (or on a direct `git commit`), `quality_gate.sh` still runs in full.
- **`verify.sh` surfaces `gh` errors and supports opt-in ignored checks (`#1536`)**: `verify.sh` pins `--repo <owner>/<name>` once at startup (validated against `owner/repo` so stubbed tests do not pass invalid values), prints `gh pr checks` stderr, exits `2` early after `ATOMIC_COMMIT_MAX_GH_ERRORS` (default 3) consecutive failures, and accepts comma-separated `ATOMIC_COMMIT_IGNORED_CHECKS` (e.g. `"UI Tests"`) when explicitly opted out.
- **`atomic-commit` can _never_ finish green on a PR that touches `packages/ui/**`** — that path trips `visual-regression.yml`, whose Chromatic app check `UI Tests` stays `pending` until a human accepts baselines, while `verify.sh` counts _every_ pending check and exits 2 at the deadline. The exit is deliberate (`"INCONCLUSIVE, not a failure: the PR and branch are left as they are"`), so read a non-zero `atomic-commit` on such a PR as "go look", not as a red gate: confirm the GitHub-native checks yourself, then `gh pr merge` and let branch protection decide server-side — `mergeStateStatus: UNSTABLE` is still mergeable when the pending check is not required. `Visual Regression` is path-filtered to `packages/ui/**`, `apps/web/src/**/*.css`, `apps/web/tailwind.config.*` and `apps/web/src/index.css`, so editing even a `vitest.config.ts` under `packages/ui/` is enough to trigger it.
- **Atomic rollback depends on PR ownership**: a failed check on a pre-existing PR now leaves its pushed commit and review history intact; a failed check on a PR created in the current run still closes it and force-pushes its branch back. GitHub may reject reopening after that rollback, so use a replacement PR.
- **`push.sh` pushes rewritten branches with an explicit-SHA lease and guards remote work by patch, not SHA**: it captures the remote tip via `git ls-remote`, fails with the real fetch error when the tip object is missing locally (`git cat-file -e`), and stops before any rebase when `git cherry HEAD <tip>` shows `+` commits (remote patches absent locally) — SHA ancestry alone would false-refuse a branch the user already rewrote locally, which is the authorized lease-push flow. It defers the rebase to the real push phase so `--check-only` stays side-effect free, and pushes with `--force-with-lease=<branch>:<sha>`; a rejected lease exits 1 with a manual-reconcile message and no retry. `--force-if-includes` is deliberately not used — the pre-rebase patch guard already protects remote work, and it would false-reject rebases that drop patch-already-upstream commits. Found when a behind-branch push on #1715 was rejected non-fast-forward, then refined by PR Lens review on #1717; if `run.sh` ever rolls back across a rebase, its soft reset targets the pre-rebase SHA — recover from `git reflog`.
- **`validate.sh` is fail-closed on gate exit 3 (ADR-187)**: any gate `SKIP_*` var (`SKIP_LINT`, `SKIP_TYPECHECK`, `SKIP_TESTS`, `SKIP_SMOKE`, `SKIP_DESIGN`, …) makes `quality_gate.sh` exit 3, which `validate.sh` treats as failure — so `SKIP_DESIGN=1 ./scripts/quality_gate.sh` is fine for a manual run, but `./scripts/atomic-commit/run.sh` re-runs the gate itself and rejects skipped phases. Invoke the orchestrator with no gate `SKIP_*` set. The pre-commit framework's own `SKIP=markdownlint` hook skip is a different mechanism (hook id, not a gate var) and does not affect the gate.

## CI self-fix loop

`scripts/atomic-commit/verify.sh` exits `0` = all checks passed, `1` = at least one check failed, `2` = inconclusive (deadline reached, no checks ever appeared, or GitHub unreachable). The exit code is the whole decision surface — `run.sh` maps it through `scripts/lib/verify-outcome.sh` (`decide_verify_action`): `0` → passed, `1` → rollback on a PR this run created, `preserve` on a pre-existing PR, `2` → keep the commit and PR and let the operator decide.

- **Exit 2 = STOP for manual diagnosis, never retry.** It is not a red gate: the timeout, the missing-checks grace window (`ATOMIC_COMMIT_NO_CHECKS_GRACE`, default 300 s) and the unreachable-API case all land there, and re-running the loop just burns the same budget again. Read the state yourself — `gh pr checks <PR>` and `gh pr view <PR> --json url` — then decide: wait for pending checks, or fix the real cause. The permanent-pending case (`packages/ui/**` → Chromatic's `UI Tests`) is also exit 2 by design.
- **Exit 1 = a real failed check; run the loop.** (1) Read the failing check's full log — `gh run view <run-id> --log-failed` — and reproduce it locally; the error text usually names the fix. (2) Make the smallest root-cause fix, then address every additional actionable issue or warning surfaced in the check output, including pre-existing findings in adjacent files; do not make speculative changes to unreported code. (3) Verify locally with the same command the check runs (`./scripts/quality_gate.sh` for gate jobs, the package's own `pnpm test` / `pnpm lint` for package jobs). (4) Review what is about to be staged — `git status --short` and `git diff` — before staging anything. (5) Stage only the explicit paths you fixed: `git add path/to/file.ts`. Never `git add -A` / `git add .` — the working tree may hold unrelated user changes, and a blanket add silently ships them.
- **Unstage before re-staging**: `git restore --staged <path>` puts a path back into the working tree without touching its contents, so a mis-staged file can be pulled back out before the next commit.
- **No autonomous fixer, no auto-stage.** The loop is a human/agent-driven sequence of inspect → fix → verify → stage-by-path → re-run. A fixer script that edits files or a wrapper that stages them would bypass the "minimal fix" and "explicit path" rules that make the loop safe, and it would make the commit's contents unreviewable. There is deliberately no such script in `scripts/`.
- **Every CI failure, warning, or diagnostic is in scope** (including pre-existing and unrelated findings). Fix its root cause in the current change, then rerun the failing sensor and affected callers. Never defer to a GOAP plan, ADR, or follow-up issue. If an external blocker prevents resolution, capture exact evidence and leave the task incomplete/uncommitted.

## Quality-gate runs must be serialized

- **`quality_gate.sh` takes an exclusive `flock`** on `${TMPDIR:-/tmp}/do-epub-studio-quality-gate.lock` and exits 2 when another instance holds it: concurrent gates share `<pkg>/coverage/.tmp` (vitest `ENOENT coverage-*.json`, "Something removed the coverage directory") and sibling tasks get SIGTERM'd (`Terminated`, exit 143) — failures that read as lint/test errors but are environmental.
- **A section failure does not stop the gate**: it keeps running the remaining phases and reports at the end, so a mid-run tail showing `✗ Workflow validation FAILED` is _not_ completion — wait for the process to exit (or the final `All Quality Gates PASSED` / `Quality Gate FAILED` banner) before starting another run, or the two runs race.
- **First-match file detection must stop `find` itself**: under `set -o
pipefail`, `find ... | grep -q .` can emit `find: standard output: Broken
pipe` after `grep` exits on the first match. Use `find -print -quit`.
- **CI must install Bats before the full gate**: `quality_gate_secondary.sh`
  runs `tests/` and `scripts/tests/` only if `bats` is on `PATH`; otherwise it
  warns and skips them. The workflow pins `bats@1.13.0`.

## Dependabot SHA-allowlist dogfooding

- **Dependabot version updates re-bump a downgraded pin to the _latest_ upstream release, not the previously pinned one.** A downgrade bait (e.g. chromaui/action v18.7.2 on main) therefore exercises `scripts/allowlist-dependabot-shas.sh`'s append path only when the latest release's SHA is absent from `ALLOWED_SHAS` — if the expected re-bump version is already allowlisted, the live run is a no-op regardless (GOAP-270 Phase 3: v18.9.0 exists upstream and is un-allowlisted, so the re-bump verifies + appends; the earlier fallback plan assumed a no-op re-bump to the allowlisted v18.8.1).
- **Check the bait's expected target SHA against the allowlist before scheduling a live append observation** — `git ls-remote <upstream> "refs/tags/<tag>^{}"` for the latest release vs `scripts/validate-shas.sh`.

## Fresh-container recovery (hooks + do-harness)

- **`.git/hooks` is not versioned — a fresh container ships with NO pre-commit/commit-msg/pre-push**, so every hook-based gate is silently inert. Run `./scripts/install-hooks.sh` (symlinks from `scripts/hooks/`) and verify with `./scripts/validate-git-hooks.sh` before trusting hook enforcement.
- **The `do-harness` binary is container-local too**: install the pinned release with `curl -fsSL "https://raw.githubusercontent.com/d-o-hub/do-harness/$(cat .do-harness-version)/scripts/install.sh" | sh -s -- --version "$(cat .do-harness-version)"` (SHA-256 verified, lands in `~/.local/bin`), then run `DO_HARNESS_AUTO_REPORT=off do-harness init-db` and `DO_HARNESS_AUTO_REPORT=off do-harness explain --set verification --since origin/main --changed`. Never run `do-harness init --force` or `do-harness hook install`; the checked-in scripts/hooks remain authoritative.
- **The pin is `.do-harness-version` (`v0.11.0`)**. `scripts/check-harness-version.mjs` and CI require JSON `name === "do-harness"` and an exact version match. Repository-owned compliance/DORA/release and CI harness commands force `DO_HARNESS_AUTO_REPORT=off`; upstream submissions stay explicit.

## check-bundle-budget.mjs covers more than the budget table

- **`walk()` collects only `.js`/`.css`** (gzip/brotli math) — binary assets were invisible to it, so onnxruntime-web's 25.6 MiB `ort-wasm-simd-threaded.asyncify.wasm` passed every local gate and CI budget check, then failed the Cloudflare Pages upload (#1188). The per-file platform cap therefore uses a separate `walkAllFiles()` over EVERY dist file; add any non-js/css rule there, never to `walk()` alone.
- **SW precache exclusion ≠ deploy exclusion**: `injectManifest.globIgnores` (`**/*.wasm`, `**/*.onnx`) keeps engine artifacts out of the service-worker manifest but leaves them in `dist/` for upload. Cloudflare Pages rejects any single file >25 MiB at asset-validation time — after install/tsc/vite/SW pass. The cap lives in `.performance-budgets.json → platformLimits.cloudflarePagesMaxFileBytes` (Plan 214 R5 single source), runs in the quality gate (post-build) + bundle-size CI, and `apps/web/vite.config.ts` drops oversize _emitted_ assets at `generateBundle` time (runtime fetches ORT wasm from its version-pinned CDN per transformers.js defaults); files copied from `public/` are the sensor's job to catch.

## Break-testing a guard before its rewrite is committed

- **Restoring with `git checkout -- <file>` after a break-test restores the _committed_ version, silently clobbering the uncommitted rewrite** — the guard then keeps failing against the pre-change file (symptom: obsolete errors, e.g. the old LOC cap or missing literal, reappear after the restore "succeeded"). Take a `cp` backup of the rewritten file before breaking a rule and restore from that, never from the index (GOAP-279).

## gate-manifest.json documents, it does not control

- **Nothing in `.github/workflows/` reads `scripts/gate-manifest.json`** — only `validate-gate-parity.sh` (which delegates PR/release checks to parser-backed `scripts/validate-gate-parity.mjs`, matching real `js-yaml` job-level check contexts and `release-readiness` steps) and `validate-coverage-parity.sh` (asserts `local.checks` contains `coverage-parity`) consume it. It is therefore documentation-with-a-linter: renaming an entry has no workflow effect, which is also how it drifted — 6/8 `release.checks` strings had zero hits in `release.yml` (3 naming drift, 3 genuinely absent; GOAP-283 / ADR-283 / issue #1207).
- **Never delete an unmet manifest claim just to quiet the `⚠`.** Removing it converts a true warning into a false green — "weakening a sensor to obtain a passing result" — so the warning stays until the gate is actually implemented or the claim retired by an explicit ADR decision.

## check-plan-references.mjs complements check-adr-index.mjs

- **The index validator proves the index is internally sound; it says nothing about citations pointing at it** (ADR-083). `check-plan-references.mjs` closes that gap: every `ADR-<n>` must resolve to `<n>-adr-*.md` (or the legacy `ADR-<n>-*.md`, e.g. `plans/ADR-201-webkit-smoke-ci.md`) or an index row, and every `GOAP-<n>` in `apps/`, `packages/`, `scripts/`, `docs/`, `analysis/` must resolve to a `plans/**/<n>-*.md` file. Three real defects motivated it: `GOAP-318` in six source files was an _issue_ number (the plan is `plans/archive/262-goap-issue-318.md`); `ADR-124` and `ADR-219` were cited but never written; `ADR-008` in the jules-delegator skill pointed at nothing. <!-- plan-refs: ignore -->
- **Two deliberate blind spots, both learned from real false positives**: `plans/` is exempt from the GOAP rule (archived records are _titled_ by issue number — `262-goap-issue-318.md` is "GOAP-318" — which is a name, not a citation), and an `ADR-<n>` that appears as a heading (`## ADR-042: …`) or an anchor link to one (`[ADR-042](#adr-042-…)`) is a definition, not a citation. Anything else that must quote a broken reference carries the inline marker `plan-refs: ignore` on that line — the test fixtures do, since they assert the failure path.
- **Local record-to-record links are checked too (rule 4)**: `plans/**/*.md` inline links whose target is a local `.md` must exist beside the linking file (fragments stripped; remote, absolute, anchor-only targets and code examples are ignored). A bulk archive move is exactly what breaks these, so this rule is the regression net for `plans/archive/` restructuring.
- **A repo-wide scan must survive a moving tree**: the walk collects paths and then reads them, so a concurrently-running test fixture (or a build) that creates and removes files crashes it with `ENOENT`. The per-file read is wrapped and skips vanished paths — the same fixture churn happens inside the `scripts/__tests__` lane, where this checker's own test runs beside `check-bundle-budget.test.mjs`.

## check-adr-index.mjs validates paths, not just counts

- **`Numbers tracked: N` is not the number of index rows**: `addNumber()` is gated on `filePath.includes('-adr-')` (ADR-083 §2 shares one numeric space between `*-goap-*` and `*-adr-*`), so adding a GOAP-only row leaves the count unchanged. Never audit coverage by this count.
- **Coverage is now enforced by path**: every root `plans/<n>-adr-*.md` / `plans/<n>-goap-*.md` must appear in some row's File cell, every backticked File-cell path must exist (multi-file cells split first), and a finished record parked under `## Proposed` fails. Add fixtures (`--root`) rather than eyeballing the index; `plans/276-goap-external-harness-benchmark-adoption.md` is the historical case that motivated it.
- **GOAP-record identity is dual (filename OR H1), because the filename rule is violable**: a record whose filename lacks `-goap-` (e.g. `316-ladybird-smoke-experiment.md`, H1 `# GOAP-316: …`) escaped both duplicate-row tracking and the coverage walk, so it sat unindexed and duplicable forever. `isGoapTitledRecord` reads the H1 (`^#\s+GOAP-\d/m`) as the fallback. Do NOT "fix" this by tracking every File-cell path: ADR pairing across rows is the sanctioned ADR-083 §2 pattern, and auxiliary docs (`003-system-design.md`) legitimately recur — filename/H1 classification is what keeps those exempt.
- **The root-record regexes anchor on the `plans/`-prefixed path, not the dirent name**: the coverage walk maps entries to `plans/<name>` first, so the record test is `/^plans\/\d+[a-z]?-(?:adr|goap)-/` (and `/^plans\/ADR-\d+/`). Anchoring `/^\d+/` against the mapped path silently matches nothing — the walk yields zero records and every coverage assertion passes as a false green.

## gh resolves the repository from your cwd

- **A deleted cwd makes `gh` return empty rather than fail loudly**: `gh` shells out to `git` to discover the repo, so from a removed directory it prints `failed to run git: fatal: Unable to read current working directory` and yields nothing — and a caller that swallows stderr (`2>/dev/null || echo "[]"`) sees a legitimate empty list. `atomic-commit`'s `verify.sh` does exactly that, so removing a worktree out from under a still-running `verify.sh` walks the 300 s "No CI checks detected" grace window and exits 2 (`atomic-commit` exit 6, INCONCLUSIVE) **while the PR is in fact fully green** — precisely what happened to #1208 (36/36 checks passing, reported as unverifiable). Never delete a worktree — or otherwise remove a process's cwd — before its background commands have finished; when a query must survive an unknown cwd, pass `--repo <owner>/<name>`, which works from anywhere.

## Chromatic posts two checks with confusable names

- **The workflow run can be green while the check that matters is pending**: `visual-regression.yml`'s job `Chromatic visual regression` finishes `SUCCESS` (`exitZeroOnChanges: true`), yet Chromatic's _separate_ external check `UI Tests` — the one `verify.sh` counts — stays `PENDING` until a human accepts baselines. "All workflow runs succeeded" is therefore not "all checks passed"; read the two apart, and expect `gh run list` to show a passing run next to a permanently pending check.

## compare-benchmarks.mjs fails on evidence, not scheduler jitter (ADR-312)

- **The regression decision is TWO bars**: a head run fails CI only when its ops/s drop clears the 30% policy threshold AND exceeds the combined relative margin of error (`rme_baseline + rme_head`) — the drop must be distinguishable from the two measurements' own noise. Drops inside the noise band print `≈` and never fail; under-threshold drops print `⚠️`. The default threshold lives in `scripts/compare-benchmarks.mjs`; CI passes no override, and `scripts/__tests__/compare-benchmarks.test.mjs` pins the decision table.
- **Why 30% and not 20%**: the `Benchmark` job's baseline/head runs on shared GitHub runners reach ±28% reported rme on the jsdom reader-core benches; a single comparison moved untouched benchmarks by −14…−19% and failed PR #1294 at −20.99% while paired local runs measured no difference. Full evidence in `plans/312-adr-benchmark-regression-gate-noise.md`. Do not raise or lower a bar here without benchmark evidence — that is "weakening a sensor" per ADR-246.
- **Fixture changes are not implementation regressions.** CI must run the same corrected benchmark inputs against base and head. PR #1377 changed the 50-anchor query from an early return to a chapter scan; comparing old and new fixtures under one name reported a false −99.99% regression. Keep the implementation and dependency graph on the base revision, not the obsolete benchmark input.

## Madge circular graph resolution

- `scripts/madge-circular-check.cjs` attaches Vite and Cloudflare import mappings to the same `filing-cabinet` instance used by Madge's nested `dependency-tree`; keep the check fail-closed on unresolved imports.
- The runtime cycle graph follows TS/TSX and code dependencies only. CSS, declaration files, and other assets are not runtime-code edges; do not suppress skipped-module warnings or claim the static check proves runtime behavior.

## Affected-package verification has one scheduler

- A recursive `pnpm --filter "...[origin/main]" run test:unit` can select the root package as well as workspace packages. The root script starts Turbo, duplicating those workspace suites beside the directly launched ones. `verify:fast` uses Turbo's equivalent dependent filter with `--concurrency=1`; preserve the shared redaction timing assertion rather than loosening it to accommodate duplicate scheduling.
- The root `test:unit` and `test:coverage` commands serialize workspace tasks with Turbo's `--concurrency=1`. Prove serialization from a forced run's `.turbo/runs` execution intervals, not its elapsed time; PR #1370 verified 8 uncached, non-overlapping tasks with Turbo 2.11.9.
- `test:unit` and `test:coverage` are separate Turbo tasks (ADR-1013): only `test:coverage` declares `coverage/**`, so a bare unit run neither declares nor produces reports and prints no missing-output diagnostics (measured 7 before the split, 0 after). Every workspace package must define `test:coverage` or `turbo run test:coverage` silently drops that suite from CI's coverage step; all eight do, each mirroring its own `test:unit` invocation.

## Cloudflare resource preflight (scripts/preflight-cloudflare.mjs)

- `scripts/preflight-cloudflare.mjs` validates that all D1, KV, and R2 resources declared in `wrangler.toml` exist in the target Cloudflare account before deployment.
- When an account has not enabled R2 Object Storage in the Cloudflare Dashboard, the API rejects with error code 10042 ("Please enable R2 through the Cloudflare Dashboard"). The script detects this condition and fails closed with actionable dashboard and CLI instructions.
- Never remove required runtime bindings (`BOOKS_BUCKET`) to bypass preflight or deployment failures; `files.ts:41` requires R2 to stream EPUB bytes and ADR-1014 requires isolated preview R2.

- `preflight-cloudflare.mjs` requires explicit `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID`; no local-account inference or config-only green path.
  Pass the token via environment variable (`export CLOUDFLARE_API_TOKEN=...`),
  which is also respected by `npx wrangler` and direct Client v4 REST calls.
  Per-resource D1/KV/R2 GETs avoid list pagination false negatives; distinguish
  404 from permission errors and R2 10042.
- `@intity/epub-js` is pinned to `0.3.96` in both consuming manifests and the
  lockfile. A range (`^0.3.96`) let a Dependabot lock refresh select `0.3.103`,
  whose missing declarations failed the Cloudflare preview build.

### ADR-index row invariants (ADR-083)

- `check-adr-index.mjs` accepts at most **one ADR row per base number**; a second row with the same leading number fails with `Exact duplicate: ADR <n>` even when both files are real. Sibling records (ADR + GOAP pair, or a second ADR sharing a number) are expressed as a **multi-file File cell**: `` `plans/250-adr-a.md`, `plans/250-adr-b.md` `` — row-level duplicate detection counts rows, not backticked paths.
- GOAP-only rows (File cell without `-adr-`) never enter the duplicate map, which is what lets a numbered plan pair coexist with its ADR row.
- Root `plans/*.md` records must be reachable from some File cell; a plan renamed into `plans/archive/` needs its index row's path updated in the same change or the `File not found` check fires.

### Ladybird smoke harness outcomes

- Keep each fixture's verdict (`pass`/`fail`/`unsupported`) separate from its classification (`application-defect`/`alpha-instability`/`webdriver-unsupported`). The process exit and failed count must include every non-pass verdict; an unsupported runtime is not a successful smoke.
- The fixture's resource-mapped `smoke.js` records `window.__smokeErrors`, but those exceptions affect the report only if the harness explicitly queries and asserts that array. Values written to `$GITHUB_ENV` are inherited by later steps; avoid re-exporting the same value through a step-level `${{ env.* }}` expression.

### Pre-commit SHA pinning and tool checksum verification (`#1538`)

- Never trust `# sha:` comments in `.pre-commit-config.yaml` when converting mutable tags to SHAs — `gitleaks@v8.18.4` and `yamllint@v1.35.1` carried wrong commented SHAs. Resolve directly with `git ls-remote --tags <repo> <tag> "<tag>^{}"` and pin the dereferenced `^{}` commit object when present (annotated tags). On hosts with npm 12+ (`npm` removed `--ignore-prepublish`), `pre-commit`'s `language: node` `markdownlint` hook fails fresh env init; use `SKIP=markdownlint` locally (`quality_gate.sh` still runs system `markdownlint` over all markdown files).
- `scripts/validate-workflows.sh` verifies `actionlint` tarballs against pinned SHA-256 digests before extraction and pins `zizmor==1.26.1`; bump both together with `.github/workflows/ci.yml` and `scripts/tests/supply-chain-hygiene.bats`.

### Skill catalog & lockfile sync (`#1539`)

- `scripts/generate-available-skills.py` and `.agents/skills/skill-evaluator/scripts/check_structure.py` skip `_*` directories (matching `validate-skills.sh` and `validate-skill-format.sh`) so `_archived/` skills never pollute `AVAILABLE_SKILLS.md` or fail structure checks.
- Always run Prettier on `.agents/skills/` **before** recomputing SHA-256 hashes in `skills-lock.json` (`sourceType: "local"`), because `check-agent-sync.mjs` hashes the final formatted `SKILL.md` bytes.

### Standalone Worker deploy & preflight (`#1542`)

- Name Worker deployment workflows `.github/workflows/worker-*.yml` so `scripts/harness/profiles.json` automatically routes changes through the Worker harness profile.
- `scripts/deploy-smoke.mjs` intentionally rejects `*.workers.dev` origins (frontend `VITE_API_BASE_URL` guard), so standalone Worker verification lives in `scripts/worker-deploy-smoke.mjs` (validating `/api/health`, `/workers/scripts/{script}/schedules` cron triggers, and `/queues` consumer + DLQ attachment).
- `scripts/preflight-cloudflare.mjs` shares binding extraction and ADR-1014 isolation checks via `scripts/lib/cloudflare-bindings.mjs` (keeping both scripts well under the 450-LOC warn zone). KV may share an ID across environments because `apps/worker/src/lib/edge-cache.ts` namespaces keys by `ENVIRONMENT`, whereas D1, R2, and Queues/DLQs must stay strictly isolated.

### Release monotonicity & changelog generation (`#1540` / ADR-1024)

- `scripts/tests/create-release-tag.bats` copies `create-release-tag.sh` into an isolated temp directory with a stubbed `git`; any helper invoked by `create-release-tag.sh` (such as `check-version-monotonicity.sh`) must also be copied into `prepare_tag_layout()` and supported by the `git` stub (`-C`, `rev-parse -q --verify`, `tag --merged`).
- `scripts/check-app-identity.mjs` enforces `VERSION >= latest reachable v* tag` (allowing post-release `main` to hold `VERSION == latest tag`), whereas `scripts/release/check-version-monotonicity.sh` enforces strict `target > latest reachable v* tag` and no local/remote tag collision at release-tagging time.
- Any BATS test that runs `git init`/`git commit` inside a temp repo must `unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR` and pass `--no-verify` on fixture commits, because `quality_gate.sh` invokes `bats` inside a `pre-commit` hook where git exports `GIT_DIR` into child processes.

### Author round-trip integration fixtures (#1544)

- The seed provisions only local SQLite identities and draft state. The real-stack spec creates the immutable revision through the Worker’s step-up upload and upload-complete routes, using local R2.

## Release automation (GOAP-316)

- `.github/workflows/auto-release.yml` derives a version from green current-main commits and prepares a release branch; a maintainer opens/reopens its PR, and the workflow never merges.
- `scripts/release/release-manager.mjs` owns deterministic SemVer derivation and changelog/version preparation. `scripts/release/release-identity.mjs` verifies exact release assets and successful workflow receipts.
- `.github/workflows/release.yml` is the only tag writer. `scripts/release/create-release-tag.sh` performs local preflight and dispatches a candidate; it never creates or pushes a tag.
- No separate release token is needed. Auto-release pushes with `GITHUB_TOKEN`, which does not retrigger PR CI; never update a branch while its PR is open. Close, rerun after green current-main CI, then reopen to trigger checks.
- `.github/workflows/auto-release.yml` uses `persist-credentials: false` and a command-scoped `http.extraheader` for the release-branch push. Stale marked proposals are retired with the job's `GITHUB_TOKEN`.
- `pnpm-workspace.yaml` allows the reviewed `protobufjs` postinstall (a dependent-version compatibility warning only); `onnxruntime-node` remains intentionally blocked and must not be approved.
- `scripts/tests/release-automation.bats` runs the deterministic release unit tests through the script quality-gate lane.

## LanguageTool pin maintenance (GOAP-1435)

- The `LanguageTool-latest-snapshot.zip` URL is rolling by design, so the pinned sha256 in `scripts/dev/languagetool.sh` drifts and `up` fails loud (ADR-274 D3). Re-pin consciously: download fresh, sanity-check size (~251 MiB) and top-level dir (`LanguageTool-6.9-SNAPSHOT` keeps `LT_PIN_VERSION`), `sed` the digest, and seed `$LT_HOME/lt.zip` with the verified download — the script skips its own download when that file exists.

## Harness select automatic path selection

- With no `--changed`/`--changed-file`/`--diff`, `scripts/harness/select.mjs` unions `git diff --name-status -z` (against `origin/main` when it exists, else `HEAD`) with `git status --porcelain -z --untracked-files=all`; rename records contribute both the old and the new path so a cross-profile move selects both profiles' skills. Output is NUL-delimited, so paths with spaces, Unicode, newlines, or a literal `->` survive intact.
- A failing `git status` probe is a hard error (exit 2): a committed diff must never mask lost untracked paths by silently producing a "complete" plan. Pass explicit paths (`--changed` per path, or `--changed-file`) to bypass automatic detection; `--diff <base> <head>` uses the same NUL parsing.
