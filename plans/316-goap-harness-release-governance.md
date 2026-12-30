# GOAP-316: Adapt do-harness release governance for d.o.EPUB Studio (issue #1525)

**Date:** 2026-12-02
**Status:** DONE — #1525 closed. PR #1530 added release checks and PR #1594 automated governed proposals.

## Goal

Adopt do-harness's reviewable release proposal, green-main validation,
candidate/recovery identity, and release-completion receipt while preserving
this repository's application-specific gates and artifact set.

## Selected policy

- A release proposal is derived from Conventional Commits since the highest
  reachable `vX.Y.Z` tag. `feat` → minor; `fix`/`perf` → patch; breaking →
  major, mapped to minor before 1.0.0; all release-worthy changes in `0.0.x`
  → patch. Non-conventional subjects are release-worthy patch changes; other
  recognized Conventional Commit types do not cause a release alone.
- Require three release-worthy commits per batch. Manual `force` bypasses only
  this threshold, never green CI, review, release gates, monotonicity, or prior
  release completion.
- An exact successful push-CI run on the current `main` SHA is required for
  derivation and shipping. Release PRs are opened/refreshed automatically but
  are never auto-merged.
- A release version on `main` without its tag is `pending`; a latest reachable
  tag without a completion receipt is `pending-release`. Recover the incomplete
  tag before proposing or shipping a later version.
- The candidate workflow creates an annotated tag only after required gates,
  artifact build/signing/attestation/checksum generation succeed. Existing tags
  are immutable; recovery dispatches the current workflow from `main` against
  the original tag payload.
- Completion means the exact five expected GitHub Release assets exist and the
  release workflow has completed successfully. Only then is
  `release/verified/vX.Y.Z` recorded as the receipt.
- No npm/crates or other registry publishing is applicable.

## Lifecycle

### Proposal

`.github/workflows/auto-release.yml` runs after successful `CI` completion on
`main` and can be manually re-run. It checks that `main` still equals the CI
SHA, verifies the prior receipt, derives the bump, and prepares
`release/vX.Y.Z` using `scripts/release/release-manager.mjs`. It updates
`VERSION`, root/immediate workspace manifests, and `CHANGELOG.md`, then pushes
the release branch. The workflow does not create a PR; its Actions summary
provides a compare link. A maintainer opens/reopens the PR and includes the
`<!-- do-epub-studio-auto-release -->` marker so normal PR checks run and stale
proposals can be retired.

The workflow uses `GITHUB_TOKEN`; no dedicated release token is needed. It
does not update a branch while its PR is open, because bot pushes would not
retrigger PR CI. If main advances, close the PR, rerun auto-release after
current-main CI succeeds, then reopen the refreshed PR to rerun checks.
Maintainers review and merge only after all checks are green. The workflow
never auto-merges.

### Candidate publish

After the merged version's exact main SHA has a successful push-CI run,
auto-release dispatches `.github/workflows/release.yml` with `tag` and
`candidate_sha`.

`release.yml` accepts workflow dispatches from `main` only:

- candidate mode, requiring the candidate SHA to equal the current `main` head
  and refusing any existing remote tag;
- existing-tag recovery mode, requiring the tag to exist and omitting
  `candidate_sha`.

Direct tag pushes do not trigger the workflow. The release job is the only tag
writer and creates a candidate tag only after its gates and artifact build.

The readiness gate verifies tag/version, current-main ancestry, successful
main CI, every required release-time check, and rejects any completed
non-green optional check. It also requires the prior release receipt. The
verified candidate SHA is passed to every build/test job; recovery uses the
original tag's commit as payload and the current `main` workflow as control
plane.

The existing application gates remain: Node verification, lint/typecheck/test/
build, bundle budgets, coverage parity, CodeQL alerts, cross-browser E2E,
Lighthouse, Cloudflare Pages preview deployment and API smoke, production
smoke, SBOM, Cosign signatures, SLSA provenance, strict checksums, and
post-publish verification.

### Receipt and recovery

The `release` job publishes exactly:

1. `do-epub-studio-web.zip`
2. `do-epub-studio-web.zip.sig`
3. `sbom.cyclonedx.json`
4. `sbom.cyclonedx.json.sig`
5. `SHA256SUMS`

After production smoke, checksum/provenance checks, and exact asset-set
verification succeed, the workflow writes `release/verified/vX.Y.Z` against
the release commit, targeting its own run. `scripts/release/release-identity.mjs`
requires this status to come from `github-actions[bot]` and reference a
successful `release.yml` run. For pre-receipt releases, exact assets plus a
successful legacy tag-triggered `release.yml` run are accepted.

Recovery is dispatched against `main` with the existing `tag` and no
`candidate_sha`; tags are never deleted or moved. A failed/incomplete latest
release blocks all later releases until its receipt is valid.

## Verification

- Unit tests cover bump classification, version states, changelog generation,
  receipt identity, exact assets, and fail-closed API facts.
- Bats quality-gate integration runs the release automation unit tests.
- `scripts/validate-workflows.sh` validates both release workflows with
  actionlint and zizmor.
- Full `./scripts/quality_gate.sh` and strict recorded `do-harness` release
  verification remain required before commit.
