---
version: "1.0.0"
name: pr-review-fix
description: >
  Run end-to-end PR review, static/security checks, and auto-fix must-fix findings on a PR. Not for routine branch/merge orchestration (use github-pr-workflow).
category: workflow
allowed-tools: Read Write Edit Bash Grep Glob
license: MIT
---

# PR Review & Fix

End-to-end GitHub PR review and automated fix pipeline. Orchestrates existing
skills into a single workflow that reviews, reports, and fixes PR issues.

## When to Use

- "review PR #123"
- "review and fix this PR"
- "check PR quality"
- "fix PR issues"
- "PR code review"

## Prerequisites

- GitHub CLI (`gh` ≥ 2.70.0) authenticated
- Codacy CLI installed (`@codacy/analysis-cli`, `@codacy/codacy-cloud-cli`)
- `./scripts/quality_gate.sh` available
- `./scripts/atomic-commit/run.sh` available

## Parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| PR Number | Auto-detect from branch | PR number or full URL |
| Auto-fix | **on** | Fix must-fix issues automatically |
| Scope | full | `full` (all checks) or `diff` (changed files only) |

## Pipeline

### Phase 1: Identify PR

```bash
# From the current branch, or pass the PR number/URL as the first argument
gh pr view --json number,url,title,headRefName,baseRefName,author,state
```

Stop and ask user if no PR found.

### Phase 2: Fetch Context

```bash
# Files changed
gh pr view $PR --json files --jq '.files[].path'

# Diff
gh pr diff $PR

# CI status
gh pr checks $PR

# Inline review comments (API required, gh pr view misses these)
gh api /repos/:owner/:repo/pulls/$PR/comments

# Reviews
gh api /repos/:owner/:repo/pulls/$PR/reviews
```

### Phase 3: Code Review

Delegate to **`code-review-assistant`** skill for full PR-level analysis (risk classification, cross-file consistency, test coverage, pattern detection). Use its output to populate the Phase 7 report.

### Phase 4: Static Analysis

```bash
codacy pull-request gh d-oit do-epub-studio $PR --output json > /tmp/codacy-pr.json
```

Delegate to **`codacy`** skill for:
- Processing `newIssues[]` entries
- Checking `isUpToStandards` gate
- Categorizing fixable vs false-positive issues
- Applying fix patterns from codacy skill references

### Phase 5: Security Audit

Delegate to **`security-code-auditor`** skill. Scan for:
- Injection vulnerabilities (SQL, NoSQL, command)
- Hardcoded secrets or tokens
- Unsafe EPUB HTML handling (must use DOMPurify)
- Missing authorization checks
- Public file URL exposure
- File-system path traversal patterns

### Phase 6: Quality Check

Delegate to **`code-quality`** skill for code-smell detection across changed files. Use its output to add `should-fix` and `nit` findings to the Phase 7 report.

### Phase 7: Compile Report

Merge all findings. Use template at `templates/report-template.md`.

Severity classification:

| Severity | Criteria | Auto-fix |
|----------|----------|----------|
| **must-fix** | Security vulns, bugs, CI failures, broken tests | Yes |
| **should-fix** | Code smells, missing tests, style | No (recommend) |
| **informational** | Observations, suggestions | No (note) |
| **nit** | Minor style, formatting | No (optional) |

### Phase 8: Auto-Fix

Fix all **must-fix** issues:

1. **Simple fixes** (formatting, imports, unused vars) → direct Edit
2. **Code quality** (DRY, naming) → direct Edit per code-quality patterns
3. **Complex fixes** (architecture, security) → delegate to **`goap-agent`**
4. **CI action fixes** → delegate to **`github-actions-version-fix`**

Verify after each fix:

```bash
./scripts/minimal_quality_gate.sh
```

**Never auto-fix**: merge conflicts, auth/security logic, release PRs.

### Phase 9: Re-verify

```bash
# Stage explicit fixed files only (never `git add -A`)
git add <fixed-files...>
./scripts/atomic-commit/run.sh --message "fix(scope): address PR review findings" --body "Auto-fixed must-fix issues from PR review"
git push

# Monitor CI (avoid hanging --watch on non-required checks)
gh pr checks "$PR"
```

If CI fails, investigate and fix. Never bypass with `--admin`.

### Phase 10: Merge Readiness (MANDATORY before merge)

1. Confirm `mergeStateStatus` is `CLEAN` (rebase onto `origin/main` if `BEHIND`).
2. Confirm zero unresolved review threads via GraphQL `reviewThreads` (fix real issues; resolve documented false positives with an explanatory reply).
3. Check Chromatic visual baselines if UI/ARIA changed.
4. Confirm all required checks pass (`gh pr checks "$PR"`), then run `gh pr merge "$PR" --squash` — **never `--auto` or `--admin`**.

See `references/merge-readiness.md` for the exact GraphQL queries and rebase commands.

## Delegation Map

| Phase | Skill | Purpose |
|-------|-------|---------|
| Code Review | `code-review-assistant` | Holistic PR analysis |
| Static Analysis | `codacy` | Required check orchestration |
| Security | `security-code-auditor` | Vulnerability audit |
| Quality | `code-quality` | Code smell detection |
| Complex Fixes | `goap-agent` | Multi-step fix orchestration |
| CI Fix | `github-actions-version-fix` | Broken action references |
| CI Monitor | `github-pr-workflow` | Branch/PR lifecycle & CI polling |

## Quality Checklist

- [ ] PR identified and context fetched
- [ ] All review phases completed
- [ ] Findings classified by severity
- [ ] Must-fix issues auto-fixed
- [ ] Quality gate passes after fixes
- [ ] Merge-readiness steps 1–3 run (see Phase 10)
- [ ] Report delivered to user

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "`--auto` is the safe way to merge — it merges as soon as CI is green." | `--auto` fires asynchronously and silently fails when the branch is BEHIND or threads are unresolved. Work Steps 1–3, then merge directly with `gh pr merge <N> --squash`. |
| "`gh pr view $PR` shows no review comments, so there is nothing to resolve." | `gh pr view` misses inline review comments — only `gh api /repos/:owner/:repo/pulls/$PR/comments` returns them; thread state comes from the `reviewThreads` GraphQL query. |
| "The OwlWatch hit on the plan markdown names a real vulnerability, so the code must change." | OwlWatch scans `plans/` and `agents-docs/` markdown and flags documented vulnerabilities as if they were live code; on docs-only PRs these are false positives — resolve the thread with an explanatory comment, no code change. |

## Red Flags

- [ ] `mergeStateStatus` is `BEHIND` (or `DIRTY`) when the merge command runs — Step 1 requires `CLEAN`/`MERGEABLE` first.
- [ ] `gh pr merge --auto` or `--admin` in the merge command (`--auto` never merges reliably; `--admin` bypasses CI).
- [ ] Chromatic baselines still pending while the `UI Tests` check is red.

## References

- `references/orchestration-guide.md` - Detailed delegation patterns
- `references/merge-readiness.md` - Rebase, GraphQL thread resolution, and merge checklist
- `templates/report-template.md` - Report output format
