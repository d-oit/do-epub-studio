# GOAP-1023: Seven-Domain Codebase, Workflow, Harness, Skills, Release, and Feature Audit

**Status:** IN PROGRESS (Phase 0 audit, issue filing, and plan index reconciliation COMPLETE on 2026-11-29; implementation waves open under issues #1532–#1547)
**Date:** 2026-11-29
**Issues:** #1532, #1533, #1534, #1535, #1536, #1537, #1538, #1539, #1540, #1541, #1542, #1543, #1544, #1545, #1546, #1547
**Decision:** [ADR-1023](1023-adr-codebase-workflow-skills-release-audit.md)
**Related open issues:** #1014 (GOAP-314), #1483 (PR #1528), #1485, #1491 (PR #1529), #1494 (PR #1527), #1525 (PR #1530)

## Goal

Establish an evidence-backed, non-overlapping remediation and feature roadmap across all seven engineering domains — codebase quality & security, new product features, local coding workflow, CI/harness efficiency, `.agents/skills/` optimization, release management, and dependency/toolchain updates — tracked via detailed GitHub issues and phased quality gates.

## Progress Summary

| Phase          | Scope                                                                                                                                                   | Status                    | Evidence                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Phase 0        | Seven-domain codebase audit, deduplication against open issues/PRs, file 16 GitHub issues, reconcile `plans/ADR-INDEX.md`                               | **DONE (2026-11-29)**     | Issues #1532–#1547 created; ADR-1023 + GOAP-1023 indexed; `check-adr-index.mjs` passes                            |
| Wave 1 (P0)    | Security hardening, bounded EPUB regexes, local & CI gate deduplication, `apps/epubcheck-runner` in Turbo                                               | **DONE (2026-11-30)**     | #1536 (PR #1548), #1533 (PR #1549), #1532 (PR #1550), #1537 (PR #1551) merged                                     |
| Wave 2 (P1)    | Observability/coverage, CI supply-chain hygiene, `.agents/skills/` optimization, `v0.3.0` release cut, deps/toolchain cleanup, standalone Worker deploy | **DONE (2026-12-01)**     | #1534 (PR #1553), #1538 (PR #1554), #1539 (PR #1555), #1541 (PR #1556), #1542 (PR #1558), #1540 (PR #1567) merged |
| Wave 3 (P1/P2) | Born-accessible EPUB 3 authoring, Creator-to-Author round-trip editing, footnote/glossary popover, qualified cloud editorial provider                   | **IN PROGRESS (1 in PR)** | #1543 in PR; #1544, #1545, #1546 open                                                                             |
| Wave 4 (P2)    | Drain 3 >500-LOC + 10 warn-zone LOC files, DRY worker helpers, remove `any` escapes, `plans/` collision hygiene                                         | **OPEN**                  | #1535, #1547                                                                                                      |

## Baseline Findings (2026-11-29)

- **Repository baseline:** 661 commits since tag `v0.2.0` (2026-07-12), `VERSION=0.1.0`, `AGENTS.md` at 199/200 LOC, 18 GitHub Actions workflows (50 jobs), 49 skills under `.agents/skills/`.
- **Check scripts:** `check-loc.mjs` reports 3 grandfathered files >500 LOC (`creator.ts` 1,061, `sanitizer.ts` 899, `access.ts` 503) and 10 warn-zone files (450–500 LOC). `generate-available-skills.py --check` fails on `codacy` description drift.
- **Pre-existing open backlog (not duplicated):**
  - `#1014` / GOAP-314: Render live demo `/api/*` routing (operator blocker).
  - `#1483` / PR `#1528`: Real EPUB corpus conformance & differential CI.
  - `#1485`: Transactional, quota-aware, recoverable offline book storage (in-progress local working tree).
  - `#1491` / PR `#1529`: Reader typography, navigation, and localization conformance matrix.
  - `#1494` / PR `#1527`: Supply-chain SBOM, provenance, and PR dependency review.
  - `#1525` / PR `#1530`: Adopt `do-harness` release governance & artifact verification.

## Issue Inventory & Execution Waves

### Wave 1 — P0 Security & Workflow/CI Bottlenecks (Execute First, Parallelizable)

| ID     | Issue                                                                                                                                                                    | Domain            | Priority | Deps              | Status              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | -------- | ----------------- | ------------------- |
| SEC-01 | [#1532](https://github.com/d-oit/do-epub-studio/issues/1532) Harden `RateLimiterDO` tests/validation, auth revocation coverage, and Wrangler preview isolation           | Security / Worker | P0       | None              | [x] Done (PR #1550) |
| SEC-02 | [#1533](https://github.com/d-oit/do-epub-studio/issues/1533) Enforce ADR-034 bounded regexes and parser deadlines on EPUB SMIL/XML/OPF inputs                            | Security / EPUB   | P0       | None              | [x] Done (PR #1549) |
| WF-01  | [#1536](https://github.com/d-oit/do-epub-studio/issues/1536) Eliminate local `atomic-commit`/`pre-commit` 2x–5x gate cascade and batch `markdownlint`/`shellcheck` loops | Workflow / DX     | P0       | None              | [x] Done (PR #1548) |
| HRN-01 | [#1537](https://github.com/d-oit/do-epub-studio/issues/1537) Deduplicate PR CI jobs, wire `apps/epubcheck-runner` into Turbo, and fix harness config/fail-open drift     | Harness / CI      | P0       | WF-01 recommended | [x] Done (PR #1551) |

**Wave 1 Quality Gate:**

- `./scripts/quality_gate.sh` runs once per `atomic-commit`, includes `apps/epubcheck-runner`, and passes with zero warnings.
- `pnpm --filter @do-epub-studio/worker test:coverage` exceeds 85% lines on `rate-limiter-do.ts`, `admin-session-inventory.ts`, and `invitation-cleanup.ts`.
- `node scripts/check-agent-sync.mjs` shows `AGENTS.md` ≤186/200 LOC.

### Wave 2 — P1 Quality, Skills, Release Cut, Updates & Ops (Parallelizable After Wave 1)

| ID      | Issue                                                                                                                                                                             | Domain            | Priority | Deps                              | Status              |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------- | --------------------------------- | ------------------- |
| QUAL-01 | [#1534](https://github.com/d-oit/do-epub-studio/issues/1534) Replace raw `console.*` on critical paths, enforce lint guards, and close web MFA/portability coverage gaps          | Quality / Testing | P1       | None                              | [x] Done (PR #1553) |
| HRN-02  | [#1538](https://github.com/d-oit/do-epub-studio/issues/1538) Harden `.pre-commit-config.yaml` SHA pinning, `validate-workflows.sh` checksums, and CI workflow hygiene             | CI / Supply Chain | P1       | Coordinates with #1494            | [x] Done (PR #1554) |
| SKL-01  | [#1539](https://github.com/d-oit/do-epub-studio/issues/1539) Optimize `.agents/skills`: fix policy drift & broken links, consolidate overlaps, add evals and repo-tailored skills | Skills / Agents   | P1       | None                              | [x] Done (PR #1555) |
| REL-01  | [#1540](https://github.com/d-oit/do-epub-studio/issues/1540) Cut overdue `v0.3.0` release, resolve `v0.1.0`-vs-`v0.2.0` tag/changelog drift, and automate changelog generation    | Release           | P1       | Coordinates with #1525 / PR #1530 | [x] Done (PR #1567) |
| DEPS-01 | [#1541](https://github.com/d-oit/do-epub-studio/issues/1541) Consolidate pnpm overrides, resolve dual `react-router` & `jszip`/`fflate`, and modernize toolchain configs          | Updates / Build   | P1       | Respects ADR-1433                 | [x] Done (PR #1556) |
| FEAT-01 | [#1542](https://github.com/d-oit/do-epub-studio/issues/1542) Deploy standalone Worker workflow for telemetry-retention cron and EPUB validation queue                             | Infra / Ops       | P1       | SEC-01 preview isolation          | [x] Done (PR #1558) |

**Wave 2 Quality Gate:**

- `python3 scripts/generate-available-skills.py --check`, `./scripts/validate-skills.sh`, and `./scripts/validate-workflows.sh` pass cleanly.
- `v0.3.0` tag and GitHub Release published; `scripts/check-app-identity.mjs` enforces `VERSION >= latest reachable tag`.
- `pnpm-lock.yaml` resolves a single `react-router` major and zero `jszip` production dependency.

### Wave 3 — Product Features (Architecture-Grounded)

| ID      | Issue                                                                                                                                                           | Domain              | Priority | Deps                               | Status                  |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------- | ---------------------------------- | ----------------------- |
| FEAT-02 | [#1543](https://github.com/d-oit/do-epub-studio/issues/1543) Born-accessible EPUB 3 authoring (A11y 1.1 metadata, `page-list`/landmarks, and pre-publish audit) | Authoring / A11y    | P1       | None                               | [x] Implemented (in PR) |
| FEAT-03 | [#1544](https://github.com/d-oit/do-epub-studio/issues/1544) Complete Creator-to-Author round-trip editing (EPUB-to-Draft importer and feedback apply bridge)   | Authoring / Creator | P2       | SEC-02 recommended                 | [ ] Open                |
| FEAT-04 | [#1545](https://github.com/d-oit/do-epub-studio/issues/1545) In-reader sandbox-safe footnote popovers and creator glossary lookup                               | Reader / UX         | P2       | Coordinates with #1491             | [ ] Open                |
| FEAT-05 | [#1546](https://github.com/d-oit/do-epub-studio/issues/1546) Qualify zero-retention cloud editorial provider to unblock 501 assistance dispatch                 | AI / Creator        | P2       | ADR-999 §3 corpus + GOAP-999 AI-03 | [ ] Open                |

**Wave 3 Quality Gate:**

- All new UI copy ships in all 13 locale files (`apps/web/src/i18n/*`) with passing parity tests.
- Reader iframe sandbox remains strictly script-free (`allow-scripts` absent) and passes WCAG 2.2 AA Playwright axe/keyboard checks.

### Wave 4 — Structural Refactoring & Plan Governance

| ID      | Issue                                                                                                                                                                              | Domain                     | Priority | Deps                                                   | Status   |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------- | ------------------------------------------------------ | -------- |
| QUAL-02 | [#1535](https://github.com/d-oit/do-epub-studio/issues/1535) Drain 3 grandfathered >500-LOC files, 10 LOC warn-zone files, DRY worker helpers, and remove production `any` escapes | Refactor / Maintainability | P2       | After SEC-01/FEAT-05 edits to `creator.ts`/`access.ts` | [ ] Open |
| GOV-01  | [#1547](https://github.com/d-oit/do-epub-studio/issues/1547) Clean up remaining `plans/` ADR numbering collisions, unindexed legacy files, and stale status drift                  | Docs / Governance          | P2       | None                                                   | [ ] Open |

**Wave 4 Quality Gate:**

- `node scripts/check-loc.mjs` reports 0 grandfathered baseline files and 0 warn-zone files.
- `node scripts/check-adr-index.mjs` passes with 0 errors and 0 warnings.

## Execution Notes

- Local working-tree note (2026-11-29, not in `HEAD`): before committing the in-progress offline reader changes on `apps/tests/offline-reader.spec.ts:56-61`, declare `@fontsource/instrument-serif` in `apps/tests/package.json` (or generate a testkit WOFF2 fixture) and replace `readFileSync(new URL(..., import.meta.url))` with a static/path-resolved load so `pnpm knip` and Codacy pass cleanly.
- Follow `AGENTS.md` Tier 2 #12 (`learn` skill) after each non-trivial wave PR closes.
