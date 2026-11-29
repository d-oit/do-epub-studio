#!/usr/bin/env bash
# Claude Code Stop hook: fail closed on repository checks (GOAP-276).
set -euo pipefail

if [[ -z "${CLAUDE_PROJECT_DIR:-}" ]]; then
    printf 'Stop hook error: CLAUDE_PROJECT_DIR is required.\n' >&2
    exit 2
fi

if ! cd -- "$CLAUDE_PROJECT_DIR" 2>/dev/null; then
    printf 'Stop hook error: cannot enter project directory: %s\n' "$CLAUDE_PROJECT_DIR" >&2
    exit 2
fi

run_check() {
    local name="$1"
    shift
    local output

    if ! output=$("$@" 2>&1); then
        printf 'Stop hook check failed: %s\n' "$name" >&2
        if [[ -n "$output" ]]; then
            printf '%s\n' "$output" >&2
        fi
        exit 2
    fi
}

run_check 'pnpm typecheck' pnpm typecheck
run_check 'pnpm lint' pnpm lint
run_check 'pnpm format:check' pnpm format:check
run_check 'scripts/validate-skills.sh' ./scripts/validate-skills.sh
