#!/usr/bin/env bats
# BATS tests for scripts/atomic-commit/verify.sh — the CI-check polling phase.
#
# The contract that matters: only a REAL check failure (exit 1) may destroy work.
# A deadline reached while checks are pending, or a run that never sees any
# checks, is inconclusive (exit 2) and must leave the PR and branch untouched —
# treating those as failures closed healthy PRs and force-pushed their branches
# back (PRs #1158 and #1160 were lost that way).
#
# The GitHub API is the network edge, so `gh` is stubbed; everything else runs
# for real.

setup() {
    VERIFY="$BATS_TEST_DIRNAME/../atomic-commit/verify.sh"
    STUB_DIR="$BATS_TEST_TMPDIR/bin"
    mkdir -p "$STUB_DIR"

    # Fake gh: serves checks from $FAKE_CHECKS and a fixed PR URL.
    cat > "$STUB_DIR/gh" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
    "pr checks") printf '%s\n' "${FAKE_CHECKS:-[]}" ;;
    "pr view")   printf '%s\n' "https://example.test/pull/1" ;;
    *)           printf '%s\n' "[]" ;;
esac
STUB
    chmod +x "$STUB_DIR/gh"

    export PATH="$STUB_DIR:$PATH"
}

@test "exit 0 when every check passes" {
    export FAKE_CHECKS='[{"name":"ci","state":"SUCCESS","bucket":"pass"},{"name":"lint","state":"SUCCESS","bucket":"pass"}]'
    run "$VERIFY" 1 1800
    [ "$status" -eq 0 ]
}

@test "exit 1 when a check failed" {
    export FAKE_CHECKS='[{"name":"ci","state":"FAILURE","bucket":"fail"},{"name":"lint","state":"SUCCESS","bucket":"pass"}]'
    run "$VERIFY" 1 1800
    [ "$status" -eq 1 ]
}

@test "exit 2 (inconclusive) when the deadline passes with checks still pending" {
    export FAKE_CHECKS='[{"name":"ci","state":"PENDING","bucket":"pending"}]'
    # A clock that jumps forward makes the deadline trip on the first poll
    # without waiting out a real 60s budget.
    cat > "$STUB_DIR/date" <<'STUB'
#!/usr/bin/env bash
counter="${FAKE_CLOCK_FILE:?FAKE_CLOCK_FILE required}"
n=$(cat "$counter" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s' "$n" > "$counter"
printf '%s\n' "$((1700000000 + n * 3600))"
STUB
    chmod +x "$STUB_DIR/date"
    export FAKE_CLOCK_FILE="$BATS_TEST_TMPDIR/clock"
    : > "$FAKE_CLOCK_FILE"

    run "$VERIFY" 1 60
    [ "$status" -eq 2 ]
    [[ "$output" == *"INCONCLUSIVE"* ]]
}

@test "exit 2 (inconclusive) when no checks ever appear" {
    export FAKE_CHECKS='[]'
    # Jump the clock 60s per call so the zero grace window trips on the first
    # poll. Stubbing sleep with a poll loop instead would spawn a bash process
    # per iteration and exhaust the fork budget on constrained runners.
    cat > "$STUB_DIR/date" <<'STUB'
#!/usr/bin/env bash
counter="${FAKE_CLOCK_FILE:?FAKE_CLOCK_FILE required}"
n=$(cat "$counter" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s' "$n" > "$counter"
printf '%s\n' "$((1700000000 + n * 60))"
STUB
    chmod +x "$STUB_DIR/date"
    export FAKE_CLOCK_FILE="$BATS_TEST_TMPDIR/clock-nochecks"
    : > "$FAKE_CLOCK_FILE"

    ATOMIC_COMMIT_NO_CHECKS_GRACE=0 run "$VERIFY" 1 1800
    [ "$status" -eq 2 ]
    [[ "$output" == *"INCONCLUSIVE"* ]]
}

@test "only a failed check on a newly created PR maps to destructive rollback" {
    # shellcheck source=scripts/lib/verify-outcome.sh
    source "$BATS_TEST_DIRNAME/../lib/verify-outcome.sh"

    [ "$(decide_verify_action 0)" = "passed" ]
    [ "$(decide_verify_action 1)" = "rollback" ]
    [ "$(decide_verify_action 1 existing-pr)" = "preserve" ]
    # Timeouts, unknown exit codes and a missing argument must never roll back.
    [ "$(decide_verify_action 2)" = "keep" ]
    [ "$(decide_verify_action 7)" = "keep" ]
    [ "$(decide_verify_action "")" = "keep" ]
}

@test "surfaces gh stderr and exits 2 early after consecutive gh failures" {
    cat > "$STUB_DIR/gh" <<'STUB'
#!/usr/bin/env bash
if [[ "$1 $2" == "pr checks" ]]; then
    printf 'gh: authentication failed (HTTP 401)\n' >&2
    exit 1
fi
printf '%s\n' ""
STUB
    chmod +x "$STUB_DIR/gh"

    ATOMIC_COMMIT_MAX_GH_ERRORS=1 run "$VERIFY" 1 1800
    [ "$status" -eq 2 ]
    [[ "$output" == *"authentication failed"* ]]
    [[ "$output" == *"INCONCLUSIVE"* ]]
}

@test "ignores explicitly opted-out pending checks while still failing if an ignored check fails" {
    export FAKE_CHECKS='[{"name":"ci","state":"SUCCESS","bucket":"pass"},{"name":"UI Tests","state":"PENDING","bucket":"pending"}]'
    ATOMIC_COMMIT_IGNORED_CHECKS="UI Tests" run "$VERIFY" 1 1800
    [ "$status" -eq 0 ]
    [[ "$output" == *"1 ignored"* ]]

    export FAKE_CHECKS='[{"name":"ci","state":"SUCCESS","bucket":"pass"},{"name":"UI Tests","state":"FAILURE","bucket":"fail"}]'
    ATOMIC_COMMIT_IGNORED_CHECKS="UI Tests" run "$VERIFY" 1 1800
    [ "$status" -eq 1 ]
}

@test "parses valid JSON from gh pr checks even on exit 1 (failed) or exit 8 (pending)" {
    cat > "$STUB_DIR/gh" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
    "pr checks")
        printf '%s\n' "${FAKE_CHECKS:-[]}"
        exit "${FAKE_GH_EXIT:-0}"
        ;;
    "pr view") printf '%s\n' "https://example.test/pull/1" ;;
    *)         printf '%s\n' "" ;;
esac
STUB
    chmod +x "$STUB_DIR/gh"

    export FAKE_CHECKS='[{"name":"ci","state":"FAILURE","bucket":"fail"}]'
    export FAKE_GH_EXIT=1
    ATOMIC_COMMIT_MAX_GH_ERRORS=1 run "$VERIFY" 1 1800
    [ "$status" -eq 1 ]

    export FAKE_CHECKS='[{"name":"ci","state":"SUCCESS","bucket":"pass"},{"name":"UI Tests","state":"PENDING","bucket":"pending"}]'
    export FAKE_GH_EXIT=8
    ATOMIC_COMMIT_MAX_GH_ERRORS=1 ATOMIC_COMMIT_IGNORED_CHECKS="UI Tests" run "$VERIFY" 1 1800
    [ "$status" -eq 0 ]
}
