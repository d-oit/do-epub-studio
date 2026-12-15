---
version: "1.0.0"
name: agents-md
description: >
  Create and maintain AGENTS.md rules and thin model adapters under the 200-LOC cap. Not for authoring individual skills (use skill-creator).
category: quality
allowed-tools: Read Write Edit Glob
license: MIT
---

# AGENTS.md Skill

Create comprehensive AGENTS.md files that serve as the single source of truth for AI coding agents.

## When to Use

- Creating a new project's AGENTS.md
- Updating existing AGENTS.md with new best practices
- Onboarding new team members
- Setting up quality gates for AI agents

## Structure

### Required Sections

1. **Named Constants** - Project-specific limits and configurations
2. **TIER 1 — CRITICAL** - Non-negotiable security/safety rules
3. **TIER 2 — QUALITY GATES** - Blocking checks before merge
4. **TIER 3 — STYLE** - Guidelines (advisory for gating, but still reviewed; close every surfaced actionable finding)
5. **TIER 4 — REFERENCE** - Links to detailed documentation
6. **Compliance Self-Check** - Checklist for agents to run before responding

## Named Constants Template

```bash
readonly MAX_LINES_PER_SOURCE_FILE=500
readonly MAX_LINES_PER_SKILL_MD=250
readonly MAX_COMMIT_SUBJECT_LENGTH=72
```

## TIER 1 — CRITICAL Examples

```markdown
## TIER 1 — CRITICAL (Must Follow)

- **NEVER commit to `main` directly.** Always use feature branches + PRs.
- **NEVER leak secrets.** Use environment variables, never hardcode.
- **MUST use Argon2id for password hashing.**
```

### Project-Specific TIER 1 Rules

| Rule Type | Example |
|-----------|---------|
| Security | Never expose R2 file URLs - use signed URLs |
| Auth | Revoke sessions immediately on permission change |
| Data | Use multi-signal locators for annotations |

## TIER 2 — QUALITY GATES Examples

```markdown
## TIER 2 — QUALITY GATES (Blocking)

1. Run `./scripts/quality_gate.sh` before commit.
2. Use atomic commit workflow: `./scripts/atomic-commit/run.sh`
3. Commit messages MUST follow: `type(scope): description`
```

## do-harness Workflow and Issue Closure

`agents-docs/HARNESS-WORKFLOW.md` is the canonical agent lifecycle. Before
editing, run `node scripts/harness/select.mjs --changed <path> --explain`,
read every selected skill, and reselect as paths expand. Load task-mandatory
skills even when a path profile misses them. The root `AGENTS.md` remains the
single policy source and must stay within 200 LOC and 14 KiB
(`MAX_BYTES_AGENTS_MD=14336`, enforced by `scripts/check-agent-sync.mjs`
against every line — issue #1617).

Use the repo-pinned do-harness v0.11.0 `feedback` and strict `verification`
sets with `--record`, then require current green evidence and run the full
quality gate. Fix every actionable error and warning surfaced anywhere,
including pre-existing/unrelated findings; scope and warning severity are not
exceptions. Never skip, suppress, weaken, or defer a finding. An external
blocker requires exact evidence and leaves the task incomplete/uncommitted.

## TIER 3 — STYLE Examples

```markdown
## TIER 3 — STYLE (Guidelines)

- Max 500 LOC per source file
- No hardcoded environment URLs
- **No hardcoded dates** - Use dynamic dates from environment (e.g., `date +"%Y-%m-%d"`)
- Use Zod for validation, Zustand for state
- Use Vitest + Playwright for testing
```

## Compliance Self-Check Template

```markdown
## Compliance Self-Check

- [ ] Did I read ALL of AGENTS.md?
- [ ] Did I check Named Constants?
- [ ] Did I verify no secrets in output?
- [ ] Did I run quality gate?
- [ ] Is commit message under 72 chars?
- [ ] Did I use feature branch?
```

## Skills Reference Table

```markdown
## Skills Reference

| Category | Skills |
|----------|--------|
| Backend | cloudflare-worker-api, secure-invite-and-access |
| Frontend | reader-ui-ux, epub-rendering |
| Testing | testing-strategy, testdata-builders, dogfood |
| Quality | code-quality, security-code-auditor, anti-ai-slop |
```

## Key Commands Section

```bash
# Quality gates
./scripts/quality_gate.sh

# Commit workflow
./scripts/atomic-commit/run.sh --message "type(scope): description" --body "WHY"
```

## d.o.EPUB Studio Specific Customization

### TIER 1 Additions for d.o.EPUB Studio

```markdown
- **MUST use CFI locators for EPUB annotations** per ADR-006
- **MUST handle offline-first** with proper sync conflicts
- **MUST validate EPUB structure** before rendering
```

## Quality Checklist

- [ ] All required sections present
- [ ] Named Constants match project实际情况
- [ ] TIER 1 rules are truly non-negotiable
- [ ] TIER 2 gates are enforceable
- [ ] Compliance checklist is actionable

## Integration

- **skill-creator**: Use to create new skills with proper structure
- **code-quality**: Enforce AGENTS.md rules in reviews

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "I'll describe the quality gate without pinning the exact command." | TIER 2 gates must be runnable — `./scripts/quality_gate.sh` and `./scripts/atomic-commit/run.sh` are named explicitly, because an unnamed gate cannot be enforced. |
| "The 500 LOC / 250 line limits are just prose advice." | They belong in Named Constants (`MAX_LINES_PER_SOURCE_FILE=500`, `MAX_LINES_PER_SKILL_MD=250`) so an agent can check them mechanically. |
| "A one-page doc doesn't need the Compliance Self-Check." | Compliance Self-Check is one of the six Required Sections, and it is what verifies the TIER 1 rules ("NEVER commit to `main`", "NEVER leak secrets"). |
| "An example date like `2026-01-01` is fine in a template." | TIER 3 bans hardcoded dates — derive them with `date +"%Y-%m-%d"`. |
| "Repo-specific invariants can just live in a prose paragraph." | d.o.EPUB Studio rules belong in the TIER 1 Additions block (CFI locators per ADR-006, signed URLs, session revocation on permission change). |

## Red Flags

- [ ] Named Constants block absent, so `MAX_LINES_PER_*` limits are only quotable, not checkable.
- [ ] A TIER 1 bullet phrased "should" or "prefer" instead of NEVER/MUST.
- [ ] A TIER 2 gate citing a script path that does not exist in the repo.
- [ ] Skills Reference table listing a skill with no `.agents/skills/<name>/SKILL.md`.
- [ ] Hardcoded date or environment URL inside TIER 3.

## Summary

Good AGENTS.md enables consistent, safe, high-quality AI-assisted development.
