#!/usr/bin/env bash
# Fail-closed version monotonicity check for release tagging (#1540 / ADR-1024).
#
# Verifies that a target release version X.Y.Z is strictly greater than the
# highest reachable vX.Y.Z tag on HEAD, and does not collide with an existing
# local or remote tag.
#
# Usage: scripts/release/check-version-monotonicity.sh <version> [--repo <dir>] [--skip-remote]
set -euo pipefail

VERSION=""
REPO_DIR="."
SKIP_REMOTE=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo)
      REPO_DIR="$2"
      shift 2
      ;;
    --skip-remote)
      SKIP_REMOTE=true
      shift
      ;;
    -h|--help)
      echo "Usage: $0 <X.Y.Z> [--repo <dir>] [--skip-remote]"
      exit 0
      ;;
    *)
      if [[ -z "$VERSION" ]]; then
        VERSION="${1#v}"
      else
        echo "Unexpected argument: $1" >&2
        exit 2
      fi
      shift
      ;;
  esac
done

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Invalid semver version: '$VERSION' (expected X.Y.Z)" >&2
  exit 1
fi

TAG="v${VERSION}"

if git -C "$REPO_DIR" rev-parse -q --verify "refs/tags/${TAG}" >/dev/null 2>&1; then
  echo "Tag '${TAG}' already exists locally — refusing to overwrite or collide." >&2
  exit 1
fi

if [[ "$SKIP_REMOTE" != "true" ]] && git -C "$REPO_DIR" remote get-url origin >/dev/null 2>&1; then
  if [[ -n "$(git -C "$REPO_DIR" ls-remote --tags origin "refs/tags/${TAG}")" ]]; then
    echo "Tag '${TAG}' already exists on origin — refusing to collide." >&2
    exit 1
  fi
fi

HIGHEST_TAG=$(git -C "$REPO_DIR" tag --merged HEAD --list 'v[0-9]*.[0-9]*.[0-9]*' \
  | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' \
  | sort -V \
  | tail -n 1 || true)

if [[ -n "$HIGHEST_TAG" ]]; then
  HIGHEST_VER="${HIGHEST_TAG#v}"
  if ! node - "$VERSION" "$HIGHEST_VER" <<'NODE'
const parse = (v) => v.split('.').map(Number);
const [aMaj, aMin, aPat] = parse(process.argv[2]);
const [bMaj, bMin, bPat] = parse(process.argv[3]);
const cmp = aMaj - bMaj || aMin - bMin || aPat - bPat;
if (cmp <= 0) process.exit(1);
NODE
  then
    echo "Target version '${VERSION}' must be strictly greater than latest reachable tag '${HIGHEST_TAG}' (ADR-1024)." >&2
    exit 1
  fi
fi

echo "✓ Version ${VERSION} is strictly monotonic (latest reachable tag: ${HIGHEST_TAG:-none})."
