#!/usr/bin/env bats
# Tests for scripts/release/check-version-monotonicity.sh (#1540 / ADR-1024).

setup() {
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
  REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)"
  SCRIPT="$REPO_ROOT/scripts/release/check-version-monotonicity.sh"
  TMP_REPO="$(mktemp -d)"
  git -C "$TMP_REPO" init -q
  git -C "$TMP_REPO" config user.email "test@example.invalid"
  git -C "$TMP_REPO" config user.name "Test"
  echo "0.1.0" > "$TMP_REPO/VERSION"
  git -C "$TMP_REPO" add VERSION
  git -C "$TMP_REPO" commit --no-verify -q -m "chore: init"
  git -C "$TMP_REPO" tag -a v0.1.0 -m "Release v0.1.0"
  echo "0.2.0" > "$TMP_REPO/VERSION"
  git -C "$TMP_REPO" add VERSION
  git -C "$TMP_REPO" commit --no-verify -q -m "chore: bump"
  git -C "$TMP_REPO" tag -a v0.2.0 -m "Release v0.2.0"
}

teardown() {
  rm -rf "$TMP_REPO"
}

@test "rejects version below latest reachable tag (0.1.0 vs v0.2.0)" {
  run bash "$SCRIPT" 0.1.0 --repo "$TMP_REPO" --skip-remote
  [ "$status" -ne 0 ]
}

@test "rejects version equal to latest reachable tag (0.2.0 vs v0.2.0)" {
  run bash "$SCRIPT" 0.2.0 --repo "$TMP_REPO" --skip-remote
  [ "$status" -ne 0 ]
}

@test "rejects invalid semver input" {
  run bash "$SCRIPT" "not-a-version" --repo "$TMP_REPO" --skip-remote
  [ "$status" -ne 0 ]
}

@test "accepts strictly greater version (0.3.0 > v0.2.0)" {
  run bash "$SCRIPT" 0.3.0 --repo "$TMP_REPO" --skip-remote
  [ "$status" -eq 0 ]
  [[ "$output" == *"strictly monotonic"* ]]
}
