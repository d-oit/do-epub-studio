#!/usr/bin/env bats

@test "release derivation and completion receipt unit tests pass" {
  run pnpm vitest run scripts/__tests__/release-manager.test.mjs scripts/__tests__/release-identity.test.mjs scripts/__tests__/generate-changelog.test.mjs
  if [ "$status" -ne 0 ]; then
    printf '%s\n' "$output" >&2
  fi
  [ "$status" -eq 0 ]
}
