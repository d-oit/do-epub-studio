# GOAP-316: Adopt do-harness release governance and artifact publishing logic (issue #1525)

## Goal

Align `do-epub-studio`'s release lifecycle with the proven release governance
and publishing flow in [d-o-hub/do-harness](https://github.com/d-o-hub/do-harness),
without weakening d.o.EPUB Studio's existing application-specific gates.

## Audit: harness release behavior → d.o.EPUB Studio mapping

Source inspected: `d-o-hub/do-harness` `main` (`.github/workflows/release.yml`,
`auto-release.yml`, `semver.yml`) at implementation time.

| Harness behavior                                                                                                                                                      | d.o.EPUB Studio equivalent today                                                                                                                        | Gap                                                                                                       | Adoption decision                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Single canonical release entry point; tags trigger `release.yml` (`push: tags: v*` + recovery dispatch)                                                               | `scripts/release/create-release-tag.sh` is the only supported tag path; pre-push hook blocks direct `v*` tag pushes; `release.yml` triggers on tag push | Parity                                                                                                    | Keep as-is.                                                                                                                            |
| Strict SemVer + workspace version parity asserted in preflight                                                                                                        | `scripts/check-app-identity.mjs` fails the gate on `VERSION` / package.json / CHANGELOG drift; tag script validates parity                              | Parity                                                                                                    | Keep as-is.                                                                                                                            |
| Release verification evidence must be green and current immediately before tagging; fail closed                                                                       | Tag script re-runs the quality gate and checks recorded green `release` evidence                                                                        | Parity                                                                                                    | Keep as-is.                                                                                                                            |
| Concurrency keyed by effective release tag, `queue: max`, `cancel-in-progress: false` — a recovery dispatch must wait behind a pending tag-push run, not supersede it | `group: ${{ github.workflow }}-${{ github.ref_name }}`, `cancel-in-progress: false`                                                                     | `queue: max` key is rejected by the actionlint version pinned in `scripts/validate-workflows.sh` (1.6.26) | Tag-keyed group + no-cancel adopted; `queue: max` deferred until actionlint is upgraded (comment records the reason in `release.yml`). |
| Protected environments for publish/deploy steps (`sdk-pypi`, `sdk-npm`)                                                                                               | `environment: production` on the publish job                                                                                                            | Parity                                                                                                    | Keep as-is.                                                                                                                            |
| Deterministic checksum manifest for every distributable artifact; uploader self-checks against it                                                                     | `SHA256SUMS` generated for web zip + SBOM, published as a release asset                                                                                 | No post-download verification of the published assets                                                     | **Adopted**: post-publish step downloads the release assets into a clean dir and runs `sha256sum --check --strict`.                    |
| Post-publish provenance verification against repo + tag                                                                                                               | SLSA provenance generated via `actions/attest-build-provenance`, but never verified                                                                     | No attestation verification                                                                               | **Adopted**: `gh attestation verify` for the web artifact against the repository.                                                      |
| Idempotent asset reconciliation on rerun (`gh release upload --clobber`)                                                                                              | `softprops/action-gh-release` overwrites same-named assets on rerun                                                                                     | Parity                                                                                                    | Keep as-is.                                                                                                                            |
| Recovery dispatch (`workflow_dispatch` with tag input) for re-running a failed release without retagging                                                              | `release.yml` has `workflow_dispatch` (dry-run semantics documented in-workflow)                                                                        | Parity                                                                                                    | Keep as-is; now safe with `queue: max`.                                                                                                |
| Language-specific SDK publishing (crates.io / npm) with registry idempotency                                                                                          | Not applicable — web artifact + Pages deployment                                                                                                        | N/A                                                                                                       | Explicitly not adopted.                                                                                                                |
| Rust API (semver-checks) and cargo-deny/audit gates                                                                                                                   | Equivalent gates live in CI (CodeQL, dep scan, EPUBCheck) rather than in the release workflow                                                           | N/A                                                                                                       | Explicitly not adopted; app-specific quality gates stay in CI.                                                                         |

## Integrity vs provenance (documented distinction)

- `SHA256SUMS` answers "is this file the same bytes the release built?" —
  corruption detection only, no trust guarantee.
- Cosign signatures + SLSA provenance answer "was this artifact built by this
  repository, from this commit/tag, by this workflow?" — the trust guarantee.
- Both are verified post-publish now; neither embeds secret values.

## Verification

- `actionlint` + `zizmor` on `.github/workflows/release.yml`.
- Release asset list unchanged: web zip, signature, SBOM, signature,
  `SHA256SUMS` — plus post-download verification before the run is declared
  green.

## Operator flow (unchanged entry point)

1. Preflight: `./scripts/quality_gate.sh`
2. Release PR + version bump via the `release-management` skill.
3. Tag: `scripts/release/create-release-tag.sh <version>`
4. Monitor: `gh run watch` on the tag's `release.yml` run; publication ends
   with the post-publish verification step. A failed job reruns
   idempotently — the tag and release survive; assets reconcile via the
   release action's overwrite semantics.
