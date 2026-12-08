# TRIZ resolution: app release automation

## Decision

Use a least-privilege automatic preparer that derives and pushes a release branch only after the exact current `main` commit has successful CI. A maintainer opens or reopens the PR to trigger normal PR checks. The workflow never creates or merges a PR.

After the merged version is green on current `main`, dispatch the release workflow with the exact candidate SHA. Run application-specific gates and build/sign/attest/checksum artifacts before creating the immutable tag. Publish the exact asset set and record a completion receipt only after production smoke and provenance checks succeed.

Preserve a separate existing-tag recovery path that runs current workflow code against the original tagged payload and never moves or deletes an existing tag. Do not copy Rust or npm publishing behavior that does not apply to this web application.

## Guardrails

- Exact-current-main and successful push-CI checks at proposal and dispatch boundaries.
- Separate proposal, candidate, recovery, release-readiness, and publication permissions.
- `GITHUB_TOKEN` may push a proposal branch but must not update it while a PR is open; maintainers open/reopen PRs so normal PR checks run. No separate release token is needed.
- Previous release completion is proven through exact assets and a successful release workflow receipt.
- No direct tag-push trigger; `release.yml` is workflow-dispatch-only from `main`.
- Existing Pages, Worker smoke, CodeQL, cross-browser, Lighthouse, signing, attestation, checksum, and production verification remain required.
