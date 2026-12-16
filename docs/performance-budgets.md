# Performance Budgets & Bundle Baseline

> Single source for bundle performance enforcement per ADR-218 (Measured
> Performance Baseline Policy) and ADR-107 (Quality/DX Standards).

## Budget Model

`.performance-budgets.json` is the single source for bundle limits:
`gzipBudgets` caps each compressed JS/CSS file, while
`routeBudgets.*.maxSize` caps the raw bytes in each route's initial static graph:
the route entry, its transitive Vite `imports`, and each chunk's linked CSS. It
excludes Vite `dynamicImports`, which are fetched after route entry; every
dynamic JS/CSS file still receives its per-file gzip budget. There is no
separate raw per-file `bundleSize` budget.

Two enforcement layers:

1. **Absolute budgets** — every build must stay under the per-file gzip limits,
   route aggregate byte limits, and the deploy-platform per-file cap. The
   enforced CI step fails when any ceiling is exceeded
   (`BUNDLE_BUDGET_FAIL_ON_VIOLATION=1`). Wired in
   `.github/workflows/bundle-size.yml` and the release gate.
2. **Baseline delta** — growth relative to a committed `bundle-baseline.json`
   (ADR-218 D5): an entry chunk growing **>10 KB gzip** or a route total
   growing **>3% gzip** fails CI. The comparison runs in the same enforcement
   step once a `bundle-baseline.json` exists at the repo root.

## Regenerating the Baseline

`bundle-baseline.json` is a committed, machine-generated artifact. Regenerate
it whenever a performance-relevant change intentionally grows a route bundle
beyond the delta thresholds — otherwise CI fails and reviewers see a confusing
red check.

```bash
./scripts/generate-bundle-baseline.sh    # builds web + regenerates the baseline
```

This runs `pnpm --filter @do-epub-studio/web build` then
`node scripts/bundle-baseline.mjs`, writing `bundle-baseline.json` to the repo
root. Review the diff (only bundle sizes should change), then commit the
artifact **in the same PR** as the bundle change.

> **Why this is a reviewable-diff gate, not a magic guard:** CI compares the
> PR build against the baseline committed in the PR itself, so a PR can
> regenerate the baseline and pass. That is the intended contract: bundle
> growth must appear as an explicit, reviewed baseline bump rather than hiding
> in a silent regression. It also catches unintentional drift when the
> contributor forgets to regenerate.

## Coverage

The baseline covers three routes currently: `reader`, `catalog`, `admin`
(per `routeBudgets` in `.performance-budgets.json`). **Auth and offline routes
are not baselined** — tracked as a follow-up in
`plans/archive/221-goap-remaining-audit-items.md` (221-A1).

## Troubleshooting

| Symptom                                                    | Fix                                                                                                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bundle:budget:enforce` fails on entry chunk / total delta | Rebuild the route that grew, confirm the growth is intentional, then regenerate and commit the baseline                                                        |
| Absolute budget exceeded (not a delta)                     | Refactor or code-split the offending chunk; do **not** raise `gzipBudgets` without an ADR                                                                      |
| `bundle-sizes` differ between local and CI                 | Confirm both used the same lockfile and dependency set; the generator reads the Vite build manifest, so first run `pnpm install --frozen-lockfile` and rebuild |

## Incident history: 25 MiB per-file Pages cap

Asset validation fails _after_ install/tsc/vite/SW all pass and every gzip budget is green; the SW `globIgnores` precache exclusion does NOT exempt a file from the upload. `scripts/check-bundle-budget.mjs` enforces the per-file cap from `.performance-budgets.json → platformLimits` in the quality gate (post-build) and bundle-size CI, and `apps/web/vite.config.ts` drops oversize emitted assets at build time. onnxruntime-web's 25.6 MiB wasm is fetched from ORT's version-pinned CDN at runtime per transformers.js defaults (GOAP-273/#1188).
