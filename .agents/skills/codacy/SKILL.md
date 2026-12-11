---
name: codacy
version: 1.2.0
description: Use Codacy for Cloud PR/repository checks, local scans, issue triage, or fixes; choose the Cloud CLI versus the separate local analyzer explicitly.
category: quality
allowed-tools: Bash Read
license: MIT
---

# Codacy Static Analysis

Use Codacy for local static analysis and remote repository/PR checks. The
`codacy` Cloud CLI and `codacy-analysis-cli` local scanner are separate
executables; installing or authenticating one does not provide the other.

## When NOT to Use

- Non-Codacy code smells in files you're editing → use `code-quality`
- Overall PR risk, cross-file consistency, and holistic review → use `code-review-assistant`
- Applying the fixes that this skill identifies → use `pr-review-fix`

## Choose the CLI

| Goal | Binary | Scope |
|------|--------|-------|
| Remote repository or PR analysis | `codacy` | Cloud API; authenticated account |
| Local source analysis | `codacy-analysis-cli` | Local JS/TS/Shell subset |

When a user says "`Codacy CLI` is installed and authenticated", interpret that
as the Cloud `codacy` binary unless they specifically name
`codacy-analysis-cli`. Do not contradict that report because the separate local
binary is missing.

Do not infer that one binary exists because the other is installed or
authenticated. `codacy` cannot scan unpushed working-tree changes; it reports
remote repository and pull-request analysis.

## Installation & Auth

```bash
npm i -g @codacy/codacy-cloud-cli # provides `codacy`
codacy login
npm i -g @codacy/analysis-cli     # separately provides `codacy-analysis-cli`
```

The cloud CLI can also use `CODACY_API_TOKEN`. If a cloud command reports an
auth error, use `codacy info` to inspect the current account.

## PR Triage Workflow

1. **Get PR analysis**:
   ```bash
   codacy pull-request gh <org> <repo> <prNumber> --output json > /tmp/codacy-pr.json
   ```

If the PR number is unknown, list open PRs with
`codacy pull-requests gh <org> <repo> --output json`. If none exist, stop:
there is no remote PR diff for the Cloud CLI to analyze. Do not invent a PR
number or describe an unpushed local diff as Cloud-analyzed.
2. **Inspect the report:** check the top-level
   `pullRequest.isUpToStandards` flag and
   `pullRequest.quality.isUpToStandards` (default threshold: zero new issues).
   Each `newIssues[]` item has `resultDataId`, `filePath`, and `lineNumber`;
   `patternInfo.id` (e.g. `ESLint8_security_detect-non-literal-fs-filename`),
   `commitIssue.message`, and `commitIssue.lineText`.
3. **Categorize each issue:** fix real issues in code without suppression;
   suppress only verified false positives with the Cloud CLI using
   `codacy pull-request gh ... --ignore-issue <resultDataId> --ignore-reason FalsePositive`
   and justify each in the PR; fix tool misconfiguration in `.codacy.yml` or
   the underlying tool config.

   The numeric `resultDataId` is required for suppressions, not the hash.

## Fix, Don't Suppress — Patterns

See [references/fix-patterns.md](references/fix-patterns.md) for detailed fix patterns covering regex, lint, type, test, and security issues.

## Local Analysis

Only `codacy-analysis-cli` scans local files:

```bash
codacy-analysis-cli analyze --pr --output-format json
```

If the local executable is missing, state precisely that
`codacy-analysis-cli` is unavailable. Do not call Codacy itself unavailable
when the separate `codacy` Cloud CLI is installed/authenticated. For unpushed
changes with no PR, use the repository's own lint, typecheck, and focused test
commands. Do not install either CLI unless asked.

### ⚠️ Security Warning (RCE Risk)

**NEVER** use the `--install-dependencies` flag when running
`codacy-analysis-cli` on untrusted code or in a shared environment. This flag
can execute arbitrary code during dependency installation, leading to RCE.

### Local Lint Coverage Gaps

The repo's `pnpm lint` scripts scope ESLint to `src/`:

```jsonc
// apps/web/package.json
"lint": "eslint src --ext .ts,.tsx"
```

This means `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`
and other root-level configs are **not** linted locally. Codacy lints
the whole file. Always run Codacy after pushing, even if local lint
is green.

To run ESLint on a config file directly (e.g. when chasing a Codacy
finding):

```bash
pnpm exec eslint apps/web/vite.config.ts
```

## Configuration

Codacy is configured via `.codacy.yml` in the repository root. See
`references/config-format.md`. The repo currently relies on Codacy
defaults: ESLint 8 (security plugin enabled), ShellCheck, markdownlint,
Trivy for dependency scanning, CodeQL for cross-tool coverage.

**CRITICAL — Engine names must match Codacy's current tool names.**
The `eslint` engine name is **deprecated** — use `eslint-8` instead.
Using deprecated names causes Codacy to silently ignore engine-level
`exclude_paths`, leading to false positives on excluded files.

See `references/config-format.md` § "Engine Name Reference" for the
full mapping.

## Required Check vs Informational

`gh pr checks <PR>` shows Codacy as a row. On this repo (per AGENTS.md
Tier 1) it is **required**. If it shows `fail`:

1. Pull the report:
   ```bash
   codacy pull-request gh d-oit do-epub-studio <PR> --output json
   ```
2. For each `newIssues[]` entry, decide: fix or suppress.
3. Push the fix / suppression comment.
4. Re-poll `gh pr checks` until the row is `pass`.

The branch has no GitHub-side `branch protection` `required status
checks` configured, so technically the merge button is not blocked
automatically — but AGENTS.md Tier 1 forbids merging with a failing
Codacy check regardless of GitHub enforcement.

## Known Limitations

| Tool Category | Status | Note |
|---------------|--------|------|
| JS/TS/Shell   | ✅ Works | ESLint, Stylelint, ShellCheck |
| Python/Ruby   | ❌ Fails | Missing runtimes/venv issues |
| Java/PMD      | ❌ Fails | Missing Java runtime |
| opengrep test exclusions | ⚠️ Partial | `.codacy.yml` `exclude_paths` works for ESLint (when using correct engine name `eslint-8`) but cloud-side opengrep may still flag HTML-like strings in test files (`<!DOCTYPE html>`, `</html>`). Remove ALL HTML literals from tests. |
| Biome in test files | ⚠️ False positives | `useQwikValidLexicalScope` (SolidJS rule) flags `const fn = () => ...` at module scope in test files. Use `vi.fn()` wrapper instead. See fix patterns above. |

Always cross-reference with Cloud CLI for full PR data.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "Local analysis shows 0 issues, so we are good." | Analysis CLI has limited local tool support AND the repo's `pnpm lint` skips configs. Cloud CLI is the source of truth. |
| "I'll suppress it; it's a false positive." | Codacy accepts suppressions, but the bar is high. If the rule can be fixed in 2-3 lines, fix it. Suppression with no justification will be challenged in review. |
| "I'll use the issue hash for suppression." | Codacy CLI requires the numeric `resultDataId` for suppressions. |
| "ESLint 10 (local) doesn't flag it, so it's fine." | Codacy uses ESLint 8. Rule set, parser, and scope analyzer differ. Always verify on Codacy. |
| "`codacy` is installed, so `codacy-analysis-cli` must be too." | They are separate binaries and packages; select and report the exact CLI used. |
| "Authenticated Cloud CLI can analyze my unpushed working tree." | It returns remote repo/PR data; use a local analyzer or repository checks for unpushed code. |

## Red Flags

- [ ] Using deprecated engine names in `.codacy.yml` (e.g., `eslint`
      instead of `eslint-8`). Deprecated names silently break
      `exclude_paths` — files that should be excluded get analyzed,
      producing false positives. See `references/config-format.md`.
- [ ] Relying solely on local `codacy-analysis` for non-JS projects.
- [ ] Attempting to suppress issues without a valid `--ignore-reason`.
- [ ] Using issue hashes for CLI suppressions.
- [ ] **Using `--install-dependencies` flag.**
- [ ] Treating `codacy` and `codacy-analysis-cli` as interchangeable.
- [ ] Claiming Codacy Cloud is unavailable because only the local analyzer is missing.
- [ ] Requesting Cloud PR analysis for an unpushed diff when no PR exists.
- [ ] Pushing a PR without `gh pr checks` showing Codacy `pass`.
- [ ] Using bare `const fn = () => ...` at module scope in test files
      (triggers Biome `useQwikValidLexicalScope`). Use `vi.fn()` instead.
- [ ] Suppressing `security/*` rules without an inline justification
      comment and a follow-up plan entry.
- [ ] `while (true)` in production code — Codacy flags it as "Unexpected
      constant condition" and "Unnecessary conditional, value is always
      truthy". Use `for (;;)` for infinite loops; it is semantically
      identical and does not trigger constant-condition rules.
- [ ] `process.env.X || 'fallback'` in test files — Codacy flags it as
      "Non-serializable expression must be wrapped with $(...)". In test
      files, replace with a plain string literal. The env var lookup adds
      no value in a mock environment and confuses static analysis.
- [ ] `Object.hasOwn(obj, key) ? obj[key] : fallback` in test translation
      mocks — Codacy ESLint flags `obj[key]` as `security/detect-object-injection`.
      The key is a hardcoded literal in test mocks (no real injection), but
      Codacy doesn't track that. Fix: use `Map<string, string>` with `.get(key)`
      and wrap the `t` function with `vi.fn()` — avoids both `detect-object-injection`
      and `useQwikValidLexicalScope` with zero suppressions.
- [ ] Editing `.eslint.config.js` to disable a rule that Codacy
      enforces (Codacy does not read the local ESLint config — it
      runs its own).

## Impeccable vs Codacy

| Check | Tool | Scope |
|-------|------|-------|
| Code quality / security | Codacy (required) | All source files |
| Design quality (UI) | Impeccable (warning → required) | UI components |
| Accessibility | axe-core + Impeccable pre-audit | UI components |

Codacy is the **required** static-analysis check. Impeccable is a **UI-only** deterministic check for design anti-patterns. Both run in CI; Codacy blocks merge, Impeccable warns (promoted to required after first sprint).

## References

- `references/output-format.md` - JSON schema for PR analysis
- `references/supported-tools.md` - Local vs Cloud tool availability
- `references/config-format.md` - `.codacy.yml` schema
- `.agents/skills/security-code-auditor/SKILL.md` — broader security
  patterns and the `safe-regex` / OWASP mappings used by Codacy.
- `AGENTS.md` Tier 1 — required checks, pre-existing-issue policy. `.impeccable/config.json` — detector config.
