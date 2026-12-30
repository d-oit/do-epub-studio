# 318 — GOAP: Impeccable round 2 — reader regression + detector, library a11y, admin colorize

**Status:** IN PROGRESS
**Date:** 2026-12-29

## Goal

Fix the user-approved round-2 findings from the post-merge re-evaluation (reader critique 29/40, library audit 16/20, both persisted 2026-12-28T17:0xZ): the confirmed F4 draft-hydration regression introduced by the F6 re-homing in PR #1735, the detector-verified F11 undersized toolbar text, the two library accessibility P2s, and the approved admin/author semantic-text token migration. Two PRs, sequential. Branch 1: `fix/impeccable-round2-regression-a11y` (cut from up-to-date `main`, rebased onto `e86944b7`).

## Approved product decisions (user-confirmed via structured questions)

- **PR 1 scope — "Regression + detector":** F4 only (one shared owner for the annotation draft document; `useAnnotationInterchange` consumes instead of re-hydrating) with an import→same-session-export regression test and a hydration-runs-once test; F11 (raise the two `text-[10px]` toolbar spans at `ReaderToolbar.tsx:102-103,116-122` to ≥11px). No other reader findings.
- **Library — "Include a11y P2s":** raise offline remove/retry/download controls to ≥44px using the existing `.touch-target` utility; add `role="status"` to the downloading/ready spans in `BookCard.tsx`. The per-card window-focus-listener performance refactor (P2-2) stays deferred.
- **Admin/author colorize — "Approve as proposed":** ~49 raw `text-semantic-*` text usages across 24 admin/author/creator/shared files migrate to `-text` tokens; revised success/error/info-text values in light/P3 (darkened for tinted-surface contrast), new `warning-text` token in all four themes, dark error-text `oklch(81% 0.22 25.3)`, sepia adjustments, `GrantList.tsx` neutral expired-row tint (`bg-background-tertiary/60`), expanded deterministic contrast tests in `design-tokens.test.ts`. PR 2, separate branch.
- **Unchanged from round 1:** cream/paper palette stays (detector `cream-palette` is an accepted false positive); no new UI strings are needed in either PR (class/attribute/token changes only), so no 13-locale churn.

## Decomposition (sequential — two PRs, shared gate infrastructure)

1. **PR 1a — F4 regression fix.** Read `useAnnotationInterchange.ts`, `ReaderPage.tsx`, `ExportNotesPanel.tsx`, `ImportJsonBackupSection.tsx`, `stores/reader.ts`. Give the stored draft document ONE owner (reader store slice or ReaderPage-owned ref passed down); hydration effect runs once per book/session at the ReaderPage site only; import and export read/write the same cell. Regression tests: import→same-session export returns the merged document; hydration GET fires once even when the export panel mounts.
2. **PR 1b — F11.** `ReaderToolbar.tsx`: two `text-[10px]` spans → ≥11px. Verify with detector re-scan where feasible (parsed-page rules need a running page; source scans are regex-only).
3. **PR 1c — Library a11y P2s.** `BookCard.tsx`: `.touch-target`/`min-h-11 min-w-11` on remove (`:25-32`), retry-remove (`:50-57`), download (`:75-82`); `role="status"` on downloading (`:64-68`) and ready (`:14`) spans. Unit tests updated/added.
4. **Gate + commit PR 1** via `./scripts/atomic-commit/run.sh` (full quality gate first).
5. **PR 2 — Admin/author colorize.** Retrieve the phase-1 migration plan from subagent `colorize-admin` (scratchpad `phase1-text-token-migration.md`): exact file/line list, old→new class mapping, per-theme token values. Implement migrations + `globals.css` token revisions + `GrantList.tsx` tint + expanded `design-tokens.test.ts` contrast coverage. Gate + commit PR 2 on a second branch off latest main.
6. **Synthesize.** Re-run detectors on touched surfaces; update persisted snapshots only via a fresh critique/audit run (not by hand); `learn` skill per Tier 2 #12; register plan 318 in `plans/ADR-INDEX.md` and mark DONE with evidence.

## Quality gates (before every commit, no exceptions)

- Targeted Vitest runs for touched files only, serialized (never two heavy suites concurrently; check `free -m` ≥ ~2.8 GB before inference-heavy runs).
- `pnpm typecheck`; `turbo run lint` across ALL packages (`--max-warnings 0`).
- `./scripts/quality_gate.sh` before each commit; `SKIP=markdownlint` only for the local pre-commit framework hooks (npm 12 host quirk) — never gate `SKIP_*` variables.
- Stage explicit paths only (never `git add -A`); stage deletions before `scripts/check-loc.mjs` runs (it enumerates the git index).
- Commits via `./scripts/atomic-commit/run.sh`, subject ≤72 chars; push + PR authorized; NEVER merge without explicit instruction.
- New/changed text tokens computed ≥4.5:1 on light/sepia/P3-light/dark surfaces including `/10`–`/20` tints (OKLCH→sRGB math pinned in `design-tokens.test.ts`).

## Verification

- F4: regression test proves import→export consistency and single hydration; existing interchange/export/import suites stay green.
- F11: no `text-[10px]` remains on functional toolbar text; detector element-rule finding addressed at source.
- Library: rendered/computed touch-target sizes ≥44px; status spans expose `role="status"`.
- Colorize: zero raw `text-semantic-*` TEXT usages remain in the migrated files (4 icon usages intentionally left); contrast tests pass for all four themes and tinted surfaces.
- Known pre-existing flake (do not misclassify): `apps/tests/storage-quota.spec.ts:85` `@pwa clear cached data…` fails intermittently on unmodified main (stash A/B proven in round 1).

## Out of scope

Reader F1, F2, F3, F5, F6, F7, F8, F9, F10 (new P2/P3 backlog in the persisted critique snapshot); library P2-2 (focus-listener perf) and all six P3s; any other surface. Report new observations instead of fixing them in this pass.
