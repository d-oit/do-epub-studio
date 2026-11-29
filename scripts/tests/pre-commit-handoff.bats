#!/usr/bin/env bats
# BATS tests for scripts/hooks/pre-commit tree-hash handoff from atomic-commit.
# Verifies that the hook skips re-running quality_gate.sh ONLY when the staged
# tree hash matches ATOMIC_COMMIT_VALIDATED_TREE, and always runs quality_gate.sh
# on direct commits or when framework hooks rewrite a staged file.

setup() {
    REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
    FIXTURE="$BATS_TEST_TMPDIR/repo"
    BIN="$BATS_TEST_TMPDIR/bin"
    HOOK="$FIXTURE/scripts/hooks/pre-commit"
    GATE_MARKER="$BATS_TEST_TMPDIR/quality-gate-ran"

    mkdir -p "$BIN" "$FIXTURE/scripts/hooks" "$FIXTURE/scripts/lib"
    cp "$REPO_ROOT/scripts/hooks/pre-commit" "$HOOK"
    cp "$REPO_ROOT/scripts/lib/colors.sh" "$FIXTURE/scripts/lib/colors.sh"
    chmod +x "$HOOK"

    cat > "$FIXTURE/scripts/validate-git-hooks.sh" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
    cat > "$FIXTURE/scripts/quality_gate.sh" <<'STUB'
#!/usr/bin/env bash
: > "$GATE_MARKER"
exit 0
STUB
    chmod +x "$FIXTURE/scripts/validate-git-hooks.sh" "$FIXTURE/scripts/quality_gate.sh"

    # Stub git so write-tree returns FAKE_TREE and show-toplevel points to FIXTURE.
    cat > "$BIN/git" <<'STUB'
#!/usr/bin/env bash
case "$*" in
    "rev-parse --show-toplevel") printf '%s\n' "$FIXTURE" ;;
    "write-tree")                printf '%s\n' "${FAKE_TREE:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}" ;;
    "diff --cached --name-only --diff-filter=ACMR -z") exit 0 ;;
    *) exit 0 ;;
esac
STUB
    chmod +x "$BIN/git"

    export FIXTURE
    export GATE_MARKER
    export PATH="$BIN:$PATH"
}

@test "direct commit without ATOMIC_COMMIT_VALIDATED_TREE runs quality_gate.sh" {
    unset ATOMIC_COMMIT_VALIDATED_TREE || true
    export FAKE_TREE="1111111111111111111111111111111111111111"

    run "$HOOK"
    [ "$status" -eq 0 ]
    [ -e "$GATE_MARKER" ]
}

@test "atomic-commit handoff skips duplicate quality_gate.sh when staged tree matches" {
    export FAKE_TREE="2222222222222222222222222222222222222222"
    export ATOMIC_COMMIT_VALIDATED_TREE="2222222222222222222222222222222222222222"

    run "$HOOK"
    [ "$status" -eq 0 ]
    [ ! -e "$GATE_MARKER" ]
    [[ "$output" == *"already passed for staged tree"* ]]
}

@test "mismatched tree hash (e.g. file rewritten by hook) re-runs quality_gate.sh" {
    export FAKE_TREE="3333333333333333333333333333333333333333"
    export ATOMIC_COMMIT_VALIDATED_TREE="2222222222222222222222222222222222222222"

    run "$HOOK"
    [ "$status" -eq 0 ]
    [ -e "$GATE_MARKER" ]
}
