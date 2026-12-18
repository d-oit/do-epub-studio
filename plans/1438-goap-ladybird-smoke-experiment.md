# GOAP-1438: Opt-in Ladybird alpha reader smoke experiment

**Status:** DONE (acceptance criteria below all met; issue #1524 closed)
**Date:** 2026-11-28
**Renumbered:** formerly filed as `316-ladybird-smoke-experiment.md` — that
number collided with the GOAP-316 release-governance record and violated the
ADR-083 §2 `0NN-goap-*` naming rule, leaving the record unindexed; moved to
the next free number per ADR-083 "Future collisions".
**Related:** issue #1524, issue #1483 (corpus policy), docs/ladybird-experiment.md

## Goal

Give the repository an opt-in, deterministic way to observe the independent
Ladybird engine rendering EPUB-style reading content, without adding it as a
supported target or affecting CI duration/required checks.

## State analysis

- The repo's browser coverage is Chromium/Firefox/WebKit via Playwright; no
  independent engine evidence exists.
- Ladybird reached public alpha with a W3C WebDriver HTTP implementation
  (`ladybird-driver`); it is not a Playwright backend, so the harness speaks
  the raw WebDriver protocol.
- The multilingual corpus fixtures (`packages/testkit`) are the closest
  content-level definition of "reader fixture"; the harness mirrors those
  content categories deterministically (no binaries/network/licensed books).

## Work packages

1. **WP1 — Harness:** `scripts/ladybird-smoke/run-smoke.mjs` + `fixtures.mjs`:
   launches `ladybird-driver --headless` on loopback, serves fixture pages via
   `--resource-map`, runs per-fixture checks, captures screenshots, writes
   `report.json` with per-failure classification (application-defect /
   engine-limitation / webdriver-unsupported / alpha-instability). Opt-in:
   skips (exit 0) unless a driver binary is configured; `LADYBIRD_SMOKE_OFF=1`
   disables unconditionally.
2. **WP2 — Tests:** `scripts/tests/ladybird-smoke.bats` — skip paths plus
   stub-driver happy path (report contents, screenshots) and failing-check
   classification (exit 1). Stub layering: the stub implements the WebDriver
   boundary only, importing the real fixture expectations.
3. **WP3 — Docs:** `docs/ladybird-experiment.md` — official-doc-grounded
   usage, classification semantics, reproduction, disable switch, reporting
   path; explicitly non-gating.
4. **WP4 — CI:** `.github/workflows/ladybird-smoke.yml` — scheduled/
   workflow_dispatch only, requires `vars.LADYBIRD_SMOKE_ENABLED == '1'` and
   `vars.LADYBIRD_DRIVER_URL`, least-privilege permissions, artifact upload.

## Non-goals

- Not a supported browser target; no gating of merges/releases; no runtime
  dependency on Ladybird; no third-party EPUB content.
- Playwright cannot drive Ladybird; the raw WebDriver client is the point.

## Verification

- `bats scripts/tests/ladybird-smoke.bats` (4 tests).
- `node --check` on harness scripts.
- `./scripts/validate-workflows.sh` — note: zizmor's GitHub-API audit gets
  HTTP 401 in the current sandbox even on pristine `main`; actionlint/zizmor
  run green in CI.

## Acceptance criteria

- [x] Opt-in, disabled by default, exit 0 skip without binary.
- [x] Deterministic fixtures, no network, no unlicensed content.
- [x] Screenshots + diagnostics + machine-readable report with triage classes.
- [x] Existing coverage and required checks unchanged.
