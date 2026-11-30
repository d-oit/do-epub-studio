# ADR-1024: Version Monotonicity, Automated Changelog Generation, and Release Cadence

**Status:** Accepted
**Date:** 2026-11-30
**Deciders:** Project maintainer
**Related:** [GOAP-1023](1023-goap-codebase-workflow-skills-release-audit.md), [ADR-1023](1023-adr-codebase-workflow-skills-release-audit.md), [ADR-104](archive/104-adr-product-identity-and-version-governance.md), [ADR-035](archive/035-adr-release-governance.md), Issue #1540

## Context

After annotated tag `v0.2.0` (`340406bf`, 2026-07-12) was published on `main`, two later commits (`0a5f253d` and `2063a224`) reset `VERSION` and all workspace `package.json` manifests to `0.1.0` and removed `[0.2.0]` and `[0.1.1]` from `CHANGELOG.md`. Because `v0.2.0` remained a reachable ancestor tag on `main`:

1. Running `./scripts/release/create-release-tag.sh` without an argument defaulted to `0.1.0`, colliding with `v0.1.0` and regressing semver below `v0.2.0`.
2. `scripts/check-app-identity.mjs` verified `VERSION >= highest CHANGELOG.md version` but did not verify `VERSION >= latest reachable v* git tag`, so the version regression went undetected in CI.
3. Manual changelog curation fell behind over 4.5 months and 660+ commits with no conventional-commit generator or cadence reminder.

## Decision

1. **Move forward cleanly to `v0.3.0` without rewriting git history or deleting `v0.2.0`.**
   - Over 100 `feat` commits and 0 breaking changes landed after `v0.2.0`, making `0.3.0` the exact semver successor (`0.3.0 > 0.2.0`).
   - Restore the archived `[0.2.0]` and `[0.1.1]` sections in `CHANGELOG.md` for uninterrupted historical continuity.
2. **Enforce strict tag monotonicity in two fail-closed gates:**
   - `scripts/check-app-identity.mjs` fails closed if `VERSION` is lower than the highest reachable `vX.Y.Z` tag on `HEAD` (`VERSION >= latest reachable v* tag`).
   - `scripts/release/create-release-tag.sh` (via `scripts/release/check-version-monotonicity.sh`) fails closed if the target release version is `<=` the highest reachable `vX.Y.Z` tag or if `vX.Y.Z` already exists locally or on `origin`.
3. **Provide deterministic conventional-commit changelog generation in-repo (`scripts/release/generate-changelog.mjs`):**
   - Zero external binary dependency; reads `git log <from>..<to>`, groups commits into `Breaking Changes` (explicit `None.` when empty), `Security`, `Features`, `Bug Fixes`, and `Performance`, supports optional hand-curated highlights, and emits sections that satisfy `scripts/release/check-release-notes.sh`.
4. **Run a non-blocking weekly release-cadence nudge (`.github/workflows/release-cadence.yml`):**
   - Computes commit count and tag age since the latest reachable `v*` tag and publishes a workflow warning and summary whenever commits exceed 100 or tag age exceeds 30 days.

## Consequences

- `VERSION` can never silently regress below a reachable release tag again.
- Release notes generation is repeatable, fast, and aligned with `check-release-notes.sh` and `release-management` skill rules.
- Maintainers receive an automated weekly reminder before unreleased work drifts for months.
