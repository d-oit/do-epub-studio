#!/usr/bin/env bats

setup() {
    REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
    STOP_HOOK="$REPO_ROOT/scripts/hooks/claude-stop.sh"
    PROJECT="$BATS_TEST_TMPDIR/project"
    mkdir -p "$PROJECT/bin" "$PROJECT/scripts"

    cat > "$PROJECT/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$STOP_HOOK_LOG"
printf 'passing output for %s\n' "$*"
if [[ "${FAIL_CHECK:-}" == "$1" ]]; then
    printf 'synthetic failure for %s\n' "$1" >&2
    exit 1
fi
STUB
    chmod +x "$PROJECT/bin/pnpm"

    cat > "$PROJECT/scripts/validate-skills.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' skills >> "$STOP_HOOK_LOG"
printf 'passing skill validation output\n'
if [[ "${FAIL_CHECK:-}" == skills ]]; then
    printf 'synthetic skills failure\n' >&2
    exit 1
fi
STUB
    chmod +x "$PROJECT/scripts/validate-skills.sh"
}

@test "success runs typecheck, lint, format, and skill validation silently" {
    run env \
        CLAUDE_PROJECT_DIR="$PROJECT" \
        PATH="$PROJECT/bin:$PATH" \
        STOP_HOOK_LOG="$PROJECT/checks.log" \
        bash "$STOP_HOOK"

    [ "$status" -eq 0 ]
    [ -z "$output" ]
    [ "$(cat "$PROJECT/checks.log")" = $'typecheck\nlint\nformat:check\nskills' ]
}

@test "typecheck failure reports diagnostics and exits 2 immediately" {
    run env \
        CLAUDE_PROJECT_DIR="$PROJECT" \
        PATH="$PROJECT/bin:$PATH" \
        STOP_HOOK_LOG="$PROJECT/checks.log" \
        FAIL_CHECK=typecheck \
        bash "$STOP_HOOK"

    [ "$status" -eq 2 ]
    [[ "$output" == *"Stop hook check failed: pnpm typecheck"* ]]
    [[ "$output" == *"synthetic failure for typecheck"* ]]
    [ "$(cat "$PROJECT/checks.log")" = "typecheck" ]
}

@test "lint failure prevents later checks and exits 2" {
    run env \
        CLAUDE_PROJECT_DIR="$PROJECT" \
        PATH="$PROJECT/bin:$PATH" \
        STOP_HOOK_LOG="$PROJECT/checks.log" \
        FAIL_CHECK=lint \
        bash "$STOP_HOOK"

    [ "$status" -eq 2 ]
    [[ "$output" == *"Stop hook check failed: pnpm lint"* ]]
    [[ "$output" == *"synthetic failure for lint"* ]]
    [ "$(cat "$PROJECT/checks.log")" = $'typecheck\nlint' ]
}

@test "skill validation failure is reported and exits 2" {
    run env \
        CLAUDE_PROJECT_DIR="$PROJECT" \
        PATH="$PROJECT/bin:$PATH" \
        STOP_HOOK_LOG="$PROJECT/checks.log" \
        FAIL_CHECK=skills \
        bash "$STOP_HOOK"

    [ "$status" -eq 2 ]
    [[ "$output" == *"Stop hook check failed: scripts/validate-skills.sh"* ]]
    [[ "$output" == *"synthetic skills failure"* ]]
}

@test "missing project directory fails explicitly with exit 2" {
    run env -u CLAUDE_PROJECT_DIR \
        PATH="$PROJECT/bin:$PATH" \
        STOP_HOOK_LOG="$PROJECT/checks.log" \
        bash "$STOP_HOOK"

    [ "$status" -eq 2 ]
    [[ "$output" == *"CLAUDE_PROJECT_DIR is required"* ]]
}
