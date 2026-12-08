# Release Process

Release proposals are automated; release authorization remains human. The
maintainer reviews and merges the release PR. `.github/workflows/release.yml`
is the only tag writer and never auto-merges.

## Version policy

`VERSION` is the release version source of truth. `scripts/release/version-propagation.sh`
keeps the root and immediate `apps/` and `packages/` manifests aligned. Strict
monotonicity is enforced against reachable `vX.Y.Z` tags.

- `feat(...)` → minor; `fix(...)` and `perf(...)` → patch.
- `!` or `BREAKING CHANGE:` → major, mapped to minor before 1.0.0.
- In `0.0.x`, all release-worthy changes → patch.
- Non-conventional subjects → patch; maintenance-only conventional types do not
  trigger a release.
- Three release-worthy commits are required. Manual `force: true` bypasses
  only this batch threshold.

`CHANGELOG.md` is generated from commits since the latest reachable tag plus
optional `[Unreleased]` highlights. Published release sections are immutable.

## Proposal and review

A successful push-CI run on the exact current `main` SHA triggers
`.github/workflows/auto-release.yml`. It verifies the prior release receipt,
derives the next version with `scripts/release/release-manager.mjs`, updates
`VERSION`, workspace manifests, and `CHANGELOG.md`, then prepares and pushes
`release/vX.Y.Z`. It does not create a PR; the Actions summary provides a
compare link for a maintainer to open or reopen the PR manually.

Opening/reopening the PR as a maintainer triggers the normal `pull_request`
checks. Include `<!-- do-epub-studio-auto-release -->` in the PR body so later
superseding proposals can be retired. No separate release token is needed:
the branch push uses `GITHUB_TOKEN`, while a human-opened PR triggers CI.

The workflow will not update a release branch while its PR is open because a
bot push would not restart those PR checks. If `main` advances, close the PR,
rerun auto-release after current-main CI succeeds, then reopen the refreshed PR
to rerun checks. Review the version, complete manifest diff, and generated
notes before merging. The workflow never merges a PR.

## Candidate release

After the release PR is merged and the resulting exact `main` SHA has green
push CI, auto-release dispatches `release.yml` with the candidate version and
full SHA. The local preflight is also available on a clean current `main`:

```bash
./scripts/release/create-release-tag.sh [version]
```

It checks workspace versions, release notes, monotonicity, the pinned
do-harness identity, `./scripts/quality_gate.sh`, and recorded strict release
signals before dispatching. It never creates or pushes a tag. Direct `v*` tag
pushes do not trigger `release.yml`.

The release workflow accepts dispatches from `main` only. Candidate mode
requires the submitted SHA to equal the current `main` head and the tag to be
absent. Every test/build job checks out that verified SHA. Readiness also
requires successful main push CI, every required release check, and no
completed non-green check run (including optional contexts), plus monotonic
version and a valid receipt for the previous release. Application gates remain
in place: Node verification, bundle budgets, coverage parity,
CodeQL, cross-browser E2E, Lighthouse, Pages preview deployment/API smoke,
production API smoke, SBOM, Cosign signatures, SLSA provenance, strict
checksums, and post-publish verification.

`release.yml` creates the annotated tag only after all pre-publish gates,
artifact construction, signatures, attestation, and checksum generation pass.
It publishes exactly these five assets:

1. `do-epub-studio-web.zip`
2. `do-epub-studio-web.zip.sig`
3. `sbom.cyclonedx.json`
4. `sbom.cyclonedx.json.sig`
5. `SHA256SUMS`

The release job records `release/verified/vX.Y.Z` as success only after
production smoke, checksum/provenance verification, and exact asset-set
verification. The latest reachable tag must have a valid receipt before a
later version can proceed.

## Recovery

Never delete or move an existing tag. Recover an incomplete release against
current `main` using its existing tag and omit `candidate_sha`:

```bash
gh workflow run release.yml --ref main -f tag=vX.Y.Z
```

Inspect the failed workflow first. Recovery preserves the original tag payload;
completion status remains absent until every gate and artifact check succeeds.
A missing/unverifiable receipt blocks later releases.

## Verification and separate deployments

```bash
DO_HARNESS_AUTO_REPORT=off do-harness verify --set release --strict --record
DO_HARNESS_AUTO_REPORT=off do-harness status --set release --format json
gh run list --workflow=release.yml
gh release view vX.Y.Z
```

`release.yml` verifies the production API but does not deploy the Cloudflare
Worker; Worker deployment uses `.github/workflows/worker-deploy.yml`.
