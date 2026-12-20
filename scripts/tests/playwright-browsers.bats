#!/usr/bin/env bats
# Fixtures for scripts/lib/playwright_browsers.sh (issue #1663).
#
# The stubbed boundary is the `pnpm` CLI itself (the network/IO edge): the
# shim emulates `pnpm exec playwright install <browsers>` resolving installed
# revisions and `pnpm run test:e2e:smoke` dispatching the suite. Per-test env
# vars drive the emulated outcomes — warm cache (install no-ops), cold cache /
# stale revision / missing headless shell (install fails) — so no real
# network or browser download is involved.

setup() {
    LIB="$BATS_TEST_DIRNAME/../lib/playwright_browsers.sh"
    STUB_BIN="$BATS_TEST_TMPDIR/bin"
    mkdir -p "$STUB_BIN"
    export STUB_CALLS="$BATS_TEST_TMPDIR/calls.log"
    : >"$STUB_CALLS"
    cat >"$STUB_BIN/pnpm" <<'EOF'
#!/usr/bin/env bash
printf 'pnpm %s\n' "$*" >>"$STUB_CALLS"
if [ "$1" = "exec" ] && [ "$2" = "playwright" ] && [ "$3" = "install" ]; then
    printf 'stub install: %s\n' "${STUB_INSTALL_MESSAGE:-browsers already match the locked revision}"
    exit "${STUB_INSTALL_EXIT:-0}"
fi
if [ "$1" = "run" ] && [ "$2" = "test:e2e:smoke" ]; then
    printf 'stub smoke: suite executed\n'
    exit "${STUB_SMOKE_EXIT:-0}"
fi
printf 'stub: unexpected pnpm args: %s\n' "$*" >&2
exit 64
EOF
    chmod +x "$STUB_BIN/pnpm"
}

run_phase() {
    # Mirror the gate's invocation context: set -euo pipefail, stubbed PATH.
    run bash -c 'set -euo pipefail; export PATH="$1:$PATH"; source "$2"; run_local_smoke_phase pnpm chromium firefox webkit' _ "$STUB_BIN" "$LIB"
}

@test "warm custom cache without network: CLI no-ops and smoke dispatches" {
    # A warm PLAYWRIGHT_BROWSERS_PATH whose revisions already match: the
    # workspace CLI no-ops (exit 0, no download) and the suite dispatches.
    export PLAYWRIGHT_BROWSERS_PATH="$BATS_TEST_TMPDIR/warm-cache"
    mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"
    export STUB_INSTALL_EXIT=0
    run_phase
    [ "$status" -eq 0 ]
    grep -q "pnpm exec playwright install chromium firefox webkit" "$STUB_CALLS"
    grep -q "pnpm run test:e2e:smoke" "$STUB_CALLS"
    [[ "$output" == *"Playwright browsers ready"* ]]
}

@test "cold cache: CLI failure propagates with an actionable error and smoke is not dispatched" {
    export STUB_INSTALL_EXIT=1
    export STUB_INSTALL_MESSAGE="stub: download failed (network unreachable)"
    run_phase
    [ "$status" -eq 1 ]
    grep -q "pnpm exec playwright install chromium firefox webkit" "$STUB_CALLS"
    ! grep -q "pnpm run test:e2e:smoke" "$STUB_CALLS"
    [[ "$output" == *"Run \`pnpm exec playwright install chromium firefox webkit\` once with network access"* ]]
    [[ "$output" == *"download failed (network unreachable)"* ]]
}

@test "stale revision: CLI mismatch output propagates and smoke is not dispatched" {
    export STUB_INSTALL_EXIT=1
    export STUB_INSTALL_MESSAGE="stub: chromium-1255 is stale, locked revision is chromium-1259"
    run_phase
    [ "$status" -eq 1 ]
    ! grep -q "pnpm run test:e2e:smoke" "$STUB_CALLS"
    [[ "$output" == *"chromium-1255 is stale, locked revision is chromium-1259"* ]]
}
@test "missing headless shell: readiness failure cannot yield a passing smoke result" {
    export STUB_INSTALL_EXIT=1
    export STUB_INSTALL_MESSAGE="stub: missing chromium_headless_shell-1259"
    run_phase
    [ "$status" -eq 1 ]
    ! grep -q "pnpm run test:e2e:smoke" "$STUB_CALLS"
    [[ "$output" == *"missing chromium_headless_shell-1259"* ]]
}

@test "smoke suite failure after readiness passes propagates" {
    export STUB_INSTALL_EXIT=0
    export STUB_SMOKE_EXIT=1
    run_phase
    [ "$status" -eq 1 ]
    grep -q "pnpm exec playwright install chromium firefox webkit" "$STUB_CALLS"
    grep -q "pnpm run test:e2e:smoke" "$STUB_CALLS"
}
