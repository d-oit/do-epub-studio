---
version: "1.0.3"
name: release-management
description: >
  Derive, review, dispatch, recover, and verify application releases through the
  auto-release and release workflows. Not for routine feature PRs.
category: workflow
allowed-tools: Read Write Edit Bash
license: MIT
---

# Release Management

Automate SemVer derivation and the app-specific publication pipeline. Release
PRs remain maintainer-reviewed; the workflows never auto-merge.

## When to Use

- "cut a release", "bump version", "publish vX.Y.Z", "create release"
- investigate a pending or incomplete release
- inspect release-manager derivation or the release workflows

## Preconditions

- `CI` has a successful push run on current `main`.
- No separate release token is needed. The workflow uses `GITHUB_TOKEN` to
  prepare the release branch; a maintainer opens/reopens the PR to trigger
  normal `pull_request` checks.
- Cloudflare production/preview secrets and the `production` environment remain
  configured. Never remove required bindings to make a release pass.
## Version policy

Run `node scripts/release/release-manager.mjs next --format json` to inspect
commit counts, current version, and the proposed bump. The automatic workflow
also verifies the previous tag's completion receipt before acting.

- `feat(...)` → minor.
- `fix(...)` / `perf(...)` → patch.
- `!` or `BREAKING CHANGE:` → major, mapped to minor before 1.0.0.
- In `0.0.x`, all release-worthy changes → patch.
- Non-conventional subjects → patch; other conventional types alone do not
  cause a release.
- At least three release-worthy commits are required. Manual `force: true`
  bypasses only this threshold.

`CHANGELOG.md` is generated from commits since the latest reachable tag plus
any `[Unreleased]` highlights. Release sections include explicit
`### Breaking Changes` (`None.` when absent) and are immutable after publish.

## Standard workflow

1. A successful current-main `CI` push run triggers
   `.github/workflows/auto-release.yml`.
2. The workflow derives version and eligibility, then prepares/pushes
   `release/vX.Y.Z` with version propagation and a generated changelog. It does
   not create a PR; the Actions summary contains a compare link.
3. A maintainer opens or reopens the PR from that branch. Include
   `<!-- do-epub-studio-auto-release -->` in the body so later superseded
   proposals can be retired. Opening/reopening as a maintainer triggers the
   normal `pull_request` checks.
4. The workflow never updates a release branch while its PR is open: a
   `GITHUB_TOKEN` push would not restart those checks. If `main` advances,
   close the PR, rerun auto-release after current-main CI succeeds, then
   reopen the refreshed PR to rerun checks.
5. Review the diff and generated notes; confirm every required check is green.
   The workflow never auto-merges.
6. After merge, green CI on the merged main SHA lets auto-release dispatch
   `.github/workflows/release.yml` with that exact candidate SHA and version.
7. Release readiness verifies SemVer, workspace versions, main ancestry,
   successful CI, required checks, absence of completed non-green optional
   checks, and the prior completion receipt.
   The workflow then runs app-specific quality, security, performance,
   cross-browser, and preview-deployment gates. It builds and signs the web
   artifact/SBOM, generates SLSA provenance and checksums, and creates the
   immutable annotated tag only after artifact construction succeeds.
8. The workflow publishes the exact five expected assets, smokes production,
   verifies checksum/provenance, and records the `release/verified/vX.Y.Z`
   completion receipt. A later release is held until this receipt is valid.

## Operator commands

Re-derive after a transient automation failure:

```bash
gh workflow run auto-release.yml --ref main
```

Bypass only the batch threshold:

```bash
gh workflow run auto-release.yml --ref main -f force=true
```

The local fallback runs clean-main/version/changelog checks, the full quality
gate, and strict recorded `do-harness` release verification. It dispatches the
candidate; it does not create or push the tag:

```bash
./scripts/release/create-release-tag.sh [version]
```

Recover an existing tag using the current workflow from `main`. Omit
`candidate_sha`; never move or delete the existing tag:

```bash
gh workflow run release.yml --ref main -f tag=vX.Y.Z
```

## Required invariants

- Never create or push `v*` tags manually. `release.yml` is the only tag writer.
- Never tag a commit that is not the exact candidate SHA on current `main`.
- Never bypass a failed/missing CI context, app gate, monotonicity check, or
  prior-release receipt.
- Never auto-merge release PRs or edit published changelog sections.
- Never delete a tag or GitHub Release to retry. Use same-tag recovery.
- Never assume a `GITHUB_TOKEN` branch push triggered PR CI; open/reopen the PR
  as a maintainer and verify the required checks.

## Troubleshooting

| Problem | Resolution |
|---|---|
| No release branch appears | Check `gh run list --workflow=auto-release.yml`, current-main CI, the 3-commit threshold, and the Actions summary. No token is required. |
| PR checks do not start | Open/reopen the PR as a maintainer; `workflow_dispatch` is not a substitute for the normal `pull_request` checks. |
| `pending-release` blocks a new version | Recover the latest incomplete reachable tag with `gh workflow run release.yml --ref main -f tag=vX.Y.Z`; omit `candidate_sha`. |
| Candidate dispatch says main advanced | Re-run auto-release after the latest main push CI succeeds; candidates must target the exact current main SHA. |
| Candidate failed before tag creation | Fix the failing issue on main and let auto-release dispatch the current SHA; local fallback is `create-release-tag.sh`. |
| Existing tag has no completion receipt | Dispatch recovery from `main`, inspect the failed run, and keep the tag immutable. |
| Published assets/checksum/provenance fail | Recovery republishes the same tag and reconciles assets; completion status remains absent until all checks pass. |
| Release notes fail shape validation | Inspect the generated `CHANGELOG.md` section and run `scripts/release/check-release-notes.sh X.Y.Z` on the release branch. |
| Pinned harness identity fails in local fallback | Install the checksum-verified version in `.do-harness-version`, then run `node scripts/check-harness-version.mjs`. |

## Dry Run

```bash
node scripts/release/release-manager.mjs next --format json
./scripts/quality_gate.sh
```

These are read-only inspections. Do not edit version/changelog on `main` or push
a tag for a dry run.

## Rationalizations

| Rationalization | Reality |
|---|---|
| "CI is green, so the version is published." | The release workflow rechecks current-main CI, completed check runs, monotonicity, prior receipt, and app gates. |
| "Deleting a failed release tag is the simplest retry." | Release identity is immutable; recover the same tag and require the exact asset receipt. |
| "No release PR appeared, so automation is broken." | Auto-release prepares a branch; a maintainer must open/reopen its PR. Check eligibility and the Actions summary, not a release token. |

## Red Flags

- [ ] Manually pushing, moving, or deleting a `v*` tag.
- [ ] Editing a published changelog section or auto-merging a release PR.
- [ ] Treating pending/failed checks or a missing completion receipt as release success.
- [ ] Assuming a bot's `GITHUB_TOKEN` branch push reran checks on an open PR.

## References

- `docs/release-process.md`
- `plans/1024-adr-version-monotonicity-and-release-cadence.md`
- `plans/316-goap-harness-release-governance.md`
- `.github/workflows/auto-release.yml`
- `.github/workflows/release.yml`
- `scripts/release/create-release-tag.sh`
