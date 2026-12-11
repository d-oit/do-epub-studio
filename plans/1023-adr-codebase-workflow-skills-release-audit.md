# ADR-1023: Seven-Domain Audit Prioritization, Release Recovery, and Execution Policy

**Date:** 2026-11-29
**Status:** Accepted
**Deciders:** Project maintainers
**Related:** [GOAP-1023](1023-goap-codebase-workflow-skills-release-audit.md), [ADR-083](archive/083-adr-adr-numbering-policy.md), [ADR-104](archive/104-adr-product-identity-and-version-governance.md), [ADR-278](278-adr-loc-ratchet-policy.md), [ADR-1000](1000-adr-audit-evidence-and-scope.md), [ADR-1433](1433-adr-unfixable-dependency-warnings.md)

## Context

A comprehensive seven-domain audit on 2026-11-29 (code quality & security hygiene, new features, coding workflow, harness & CI, `.agents/skills/` optimization, release management, and dependency/toolchain updates) surfaced 16 actionable work streams alongside 6 existing open issues (`#1014`, `#1483`, `#1485`, `#1491`, `#1494`, `#1525`) and 4 active pull requests (`#1527`–`#1530`).

Key structural tensions require explicit policy before implementation begins:

1. **Release version drift:** `VERSION` and all 10 workspace `package.json` manifests sit at `0.1.0` after commit `0a5f253d`, while annotated tag `v0.2.0` (2026-07-12) remains an ancestor of `HEAD` with 661 commits (104 `feat`, 204 `fix`) since `v0.2.0`. Tagging `v0.1.0` or `v0.2.0` again would collide or regress SemVer.
2. **Gate overhead vs. safety:** Local `atomic-commit` + `pre-commit` cascades execute full gates 2x–5x per commit, `quality_gate.sh` spawns 1,227 `markdownlint` processes sequentially, and PR CI runs full lint/typecheck 4x while leaving `apps/epubcheck-runner` outside Turbo gates.
3. **Security and disclosure discipline:** `d-oit/do-epub-studio` is a public repository governed by `SECURITY.md`. Audit tracking issues must capture concrete hardening tasks, test coverage gaps, and config isolation without publishing exploit payloads or bypassing private disclosure for confirmed vulnerabilities.
4. **Backlog deduplication:** New work must compose cleanly with in-flight issues/PRs (`#1485` offline storage, `#1494`/`#1527` supply-chain review, `#1525`/`#1530` release governance) rather than duplicating them.

## Decision

1. **Wave-ordered execution (security and workflow before features):** Execute GOAP-1023 in four waves — Wave 1 (P0 security hardening, local/CI gate deduplication, `apps/epubcheck-runner` coverage), Wave 2 (P1 skills optimization, dependency/toolchain consolidation, `v0.3.0` release cut, standalone Worker deploy), Wave 3 (P1/P2 born-accessible EPUB authoring and product features), and Wave 4 (P2 structural LOC drain and plan/ADR governance hygiene).
2. **Move forward cleanly to `v0.3.0`:** Do not delete or force-repoint historical tag `v0.2.0`. Reconcile the `0.1.0` reset by cutting `v0.3.0` (minor bump justified by 104 `feat` commits and zero breaking markers), restoring archived `[0.2.0]`/`[0.1.1]` changelog continuity, and enforcing `VERSION >= latest reachable v* tag` in `scripts/check-app-identity.mjs` and `scripts/release/create-release-tag.sh` (`#1540`, coordinating with `#1525`).
3. **Preserve gate rigor while removing duplication:** Eliminate redundant gate executions (`#1536`, `#1537`) without weakening any sensor, dropping required checks, or overriding upstream peer/deprecation warnings protected by ADR-1433.
4. **One issue per cohesive work stream with zero overlap:** Track all 16 audit recommendations in GitHub issues `#1532`–`#1547`, explicitly cross-referencing existing open issues `#1014`, `#1483`, `#1485`, `#1491`, `#1494`, and `#1525`.

## Consequences

- Every P0 security/isolation defect (`#1532`, `#1533`) and developer/CI bottleneck (`#1536`, `#1537`) has an explicit, verifiable issue and acceptance gate before feature expansion.
- `v0.3.0` restores monotonic SemVer alignment between `VERSION`, `CHANGELOG.md`, and git tags without rewriting repository history.
- `plans/1023-goap-codebase-workflow-skills-release-audit.md` serves as the live progress ledger for all 16 issues and reconciled backlog items.
