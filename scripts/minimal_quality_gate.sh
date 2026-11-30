#!/usr/bin/env bash
# Minimal quality gate for fast iteration.
# Runs only lint/typecheck — skips tests for rapid feedback.
# Exit 0 = success, Exit 2 = errors found.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

# Source shared libs
# shellcheck source=scripts/lib/colors.sh
source "$REPO_ROOT/scripts/lib/colors.sh"

FAILED=0

# Detect package manager
if command -v pnpm &> /dev/null; then
    PM="pnpm"
    RUN="pnpm"
elif command -v npm &> /dev/null; then
    PM="npm"
    RUN="npm run"
else
    printf '%s✗ No package manager found (pnpm/npm) — failing closed (ADR-187)%s\n' "${RED}" "${NC}" >&2
    exit 2
fi

printf '%sRunning minimal quality gate (lint + typecheck only)...%s\n' "${BLUE}" "${NC}"
echo ""

# Lint only
printf '%sRunning lint...%s\n' "${BLUE}" "${NC}"
if ! OUTPUT=$($RUN lint 2>&1); then
    printf '%s✗ %s lint failed%s\n' "${RED}" "$PM" "${NC}"
    echo "$OUTPUT" >&2
    FAILED=1
elif echo "$OUTPUT" | grep -qE '^[[:space:]]+[0-9]+:[0-9]+[[:space:]]+warning[[:space:]]'; then
    printf '%s✗ %s lint emitted warnings (zero-warning policy)%s\n' "${RED}" "$PM" "${NC}"
    echo "$OUTPUT" | grep -E '^[[:space:]]+[0-9]+:[0-9]+[[:space:]]+warning[[:space:]]' | sort -u >&2
    FAILED=1
else
    printf '%s✓ %s lint passed (0 errors, 0 warnings)%s\n' "${GREEN}" "$PM" "${NC}"
fi
echo ""

# Typecheck only (skip tests)
printf '%sRunning typecheck...%s\n' "${BLUE}" "${NC}"
if ! OUTPUT=$($RUN typecheck 2>&1); then
    printf '%s✗ %s typecheck failed%s\n' "${RED}" "$PM" "${NC}"
    echo "$OUTPUT" >&2
    FAILED=1
else
    printf '%s✓ %s typecheck passed%s\n' "${GREEN}" "$PM" "${NC}"
fi
echo ""

# Guard: prevent .gitignore deletions
if ! "$REPO_ROOT/scripts/guard-gitignore.sh"; then
    FAILED=1
fi
echo ""

# Shell script checks (fast)
if command -v shellcheck &> /dev/null; then
    printf '%sRunning shellcheck...%s\n' "${BLUE}" "${NC}"
    SHELL_SCRIPTS=()
    while IFS= read -r -d '' script; do
        SHELL_SCRIPTS+=("$script")
    done < <(find . -path "./.git" -prune -o -path "./node_modules" -prune -o -path "./target" -prune -o -name "*.sh" -print0 2>/dev/null || true)
    if [ "${#SHELL_SCRIPTS[@]}" -gt 0 ]; then
        if printf '%s\0' "${SHELL_SCRIPTS[@]}" | xargs -0 shellcheck --severity=error 2>&1; then
            printf '%s✓ shellcheck passed (%d files)%s\n' "${GREEN}" "${#SHELL_SCRIPTS[@]}" "${NC}"
        else
            printf '%s✗ shellcheck failed%s\n' "${RED}" "${NC}"
            FAILED=1
        fi
    fi
fi
echo ""

# Result
if [ $FAILED -ne 0 ]; then
    printf '%s─────────────────────────────────────────────────────────────────%s\n' "${RED}" "${NC}"
    printf '%s│ ✗ Minimal Quality Gate FAILED                               │%s\n' "${RED}" "${NC}"
    printf '%s─────────────────────────────────────────────────────────────────%s\n' "${RED}" "${NC}"
    echo ""
    echo "Fix the errors above. Run full quality gate before commit:"
    echo "  ./scripts/quality_gate.sh"
    exit 2
fi

printf '%s─────────────────────────────────────────────────────────────────%s\n' "${GREEN}" "${NC}"
printf '%s│ ✓ Minimal Quality Gate PASSED                                │%s\n' "${GREEN}" "${NC}"
printf '%s─────────────────────────────────────────────────────────────────%s\n' "${GREEN}" "${NC}"
echo ""
echo "Lint + typecheck passed. Run full quality gate before commit:"
echo "  ./scripts/quality_gate.sh"
