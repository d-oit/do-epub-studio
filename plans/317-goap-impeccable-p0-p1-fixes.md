# 317 — GOAP: Impeccable reader/library P0/P1 fixes

**Status:** DONE
**Date:** 2026-12-28

## Goal

Fix the 9 user-approved findings from the impeccable critique (reader baseline 22/40) and audit (library baseline 14/20): the 8 P0/P1 findings plus F6 (user-directed despite P2). Branch: `fix/impeccable-p0-p1-reader-library` (cut from up-to-date `main`).

## Approved product decisions (user-confirmed)

- **F4 Sign Out:** keep erase-on-sign-out behavior; add a clear confirmation dialog and move the button out of the primary toolbar row into the overflow menu.
- **F6 experimental bar:** remove the permanent "EPUB Annotations 1.0 Working Draft" bar from the reader; fold draft JSON interchange into the existing Export/Import panel with plain-language labels.
- **Palette:** keep the cream/paper body palette; the detector's `cream-palette` flag is an accepted false positive for this brand.

## Decomposition (sequential — shared files forbid parallelism)

1. **harden** — F1 (notification panel off-screen), F4 (sign-out confirmation), F5 (arrow-key hijack), F7 (silent mutation failures), F3 (unconfirmed bookmark delete). Reader components, hooks, i18n, regression tests.
2. **layout** — F2: unify reader panel layering (TOC/Comments/Info at z-40 open under the z-50 toolbar, hiding close buttons).
3. **colorize** — library P1-1/P1-2: add `--color-semantic-success-text` / `--color-semantic-error-text` tokens (pattern: existing `--color-semantic-info-text`), apply at `BookCard.tsx:14,48`, rebalance `@media (color-gamut: p3)` overrides at `globals.css:172-174`.
4. **distill** — F6: remove `AnnotationInterchangeBar` from `ReaderPage`; fold draft interchange into `ExportNotesPanel` import mode; plain-language i18n in all 13 locales.
5. **polish** — verify the persisted critique snapshot backlog is cleared for the fixed findings; re-run detectors/evaluations; report score movement vs baselines.

Shared files across steps (`CommentsPanel.tsx`, `ReaderPage.tsx`, `globals.css`, `apps/web/src/i18n/*`) → steps run **sequentially**, one implementation child per step; the parent reviews each diff, runs gates, and commits atomically between steps.

## Quality gates (before every commit, no exceptions)

- Targeted Vitest runs for touched files only, serialized (never two heavy suites concurrently; ≥2.8 GB free RAM checked).
- `pnpm typecheck`; `turbo run lint` across ALL packages (`--max-warnings 0`).
- `./scripts/quality_gate.sh` before each commit.
- i18n parity tests whenever UI strings change (en.ts + 12 non-English locale files in the same change).
- Commits via `./scripts/atomic-commit/run.sh`, subject ≤72 chars, explicit path staging only (never `git add -A`).

## Verification

- Every finding verified fixed in code plus a regression test (auth-adjacent F4 requires tests per Tier 1).
- New text tokens computed ≥4.5:1 on light/sepia/P3-light/dark surfaces (OKLCH→sRGB math + rendered check where feasible).
- `impeccable detect` re-run on touched surfaces; parsed-page rules noted as not running on `.ts/.tsx` source scans.
- Final: `learn` skill per Tier 2 #12; report score movement vs the 22/40 and 14/20 baselines.

## Out of scope

All other critique/audit findings (reader F8–F29, library P2/P3 items) remain as backlog in the persisted snapshots (`apps/web/.impeccable/critique/`, `apps/web/.impeccable/audit/`); do not fix in this pass. Report any new observations instead.
