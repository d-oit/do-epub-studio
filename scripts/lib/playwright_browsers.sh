#!/usr/bin/env bash
# Local smoke-lane Playwright readiness (issue #1663).
#
# Delegates installed-revision resolution to the workspace-pinned Playwright
# CLI instead of probing cache globs: `pnpm exec playwright install ...`
# no-ops when every required browser already matches the locked
# @playwright/test revision, honors PLAYWRIGHT_BROWSERS_PATH and the separate
# headless shell, and fails loudly when a revision is missing or stale
# (fetching a missing revision requires network). Cache globs cannot
# distinguish a stale revision from the current one —
# `~/.cache/ms-playwright/chromium-*/chrome-linux/chrome` misses the
# chrome-linux64 layout — so they are deliberately not probed here.
#
# The CI lane is unaffected: scripts/quality_gate.sh skips this entire block
# when QUALITY_GATE_NO_SMOKE=1 (CI covers smoke via the dedicated e2e jobs).
#
# Sourced by scripts/quality_gate.sh; tested by
# scripts/tests/playwright-browsers.bats with stubbed `pnpm`/`npm` boundaries.

# ensure_playwright_browsers <pm> <browser>...
# Returns 0 when the workspace CLI reports every browser ready, 1 otherwise.
# Diagnostics (including the CLI's own output) go to stderr. The package
# manager is threaded through from the gate's PM detection so the npm
# fallback lane (pnpm absent) resolves browsers through `npm exec` instead of
# failing on a hardcoded pnpm.
ensure_playwright_browsers() {
    local pm="$1"
    shift
    local browsers=("$@")
    local output
    local -a install_cmd
    if [[ "$pm" == "npm" ]]; then
        # npm exec needs `--` so `install` reaches the Playwright CLI instead
        # of being parsed as an npm subcommand.
        install_cmd=(npm exec -- playwright install)
    else
        install_cmd=("$pm" exec playwright install)
    fi
    if ! output=$("${install_cmd[@]}" "${browsers[@]}" 2>&1); then
        printf '✗ Playwright browsers not ready: %s\n' "${browsers[*]}" >&2
        printf '  Run `%s %s` once with network access, then re-run the gate.\n' "${install_cmd[*]}" "${browsers[*]}" >&2
        printf '%s\n' "$output" >&2
        return 1
    fi
    return 0
}

# run_local_smoke_phase <pm> <browser>...
# The complete local smoke phase: verify browser readiness with the
# workspace-pinned CLI, then dispatch the smoke suite through the package
# manager. Returns 0 only when readiness passed AND the smoke suite passed.
# A readiness failure returns 1 WITHOUT dispatching smoke — a missing required
# binary can never yield a passing smoke result. All output streams to
# stdout/stderr for the caller to capture and report.
run_local_smoke_phase() {
    local pm="$1"
    shift
    local browsers=("$@")
    printf '  ⟳ Verifying Playwright browsers (%s) via the workspace CLI...\n' "${browsers[*]}"
    if ! ensure_playwright_browsers "$pm" "${browsers[@]}"; then
        return 1
    fi
    printf '  ✓ Playwright browsers ready\n'
    printf '  ⟳ Dispatching smoke suite: %s run test:e2e:smoke\n' "$pm"
    "$pm" run test:e2e:smoke
}
