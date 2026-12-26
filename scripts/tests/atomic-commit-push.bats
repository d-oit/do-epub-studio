#!/usr/bin/env bats
# Exercise scripts/atomic-commit/push.sh against a stubbed git: fast-forward
# pushes stay plain, rebased branches push with the TIER 1 explicit-SHA lease,
# remote work unknown to the local branch stops the flow before any rebase,
# a rejected lease stops without retry, and --check-only stays side-effect free.

setup() {
    REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
    FIXTURE="$BATS_TEST_TMPDIR/repo"
    BIN="$FIXTURE/bin"
    PUSH="$FIXTURE/scripts/atomic-commit/push.sh"
    GIT_LOG="$BATS_TEST_TMPDIR/git.log"
    REBASE_MARKER="$BATS_TEST_TMPDIR/rebase-done"

    mkdir -p "$BIN" "$FIXTURE/scripts/atomic-commit" "$FIXTURE/scripts/lib"
    cp "$REPO_ROOT/scripts/atomic-commit/push.sh" "$PUSH"
    cp "$REPO_ROOT/scripts/lib/colors.sh" "$FIXTURE/scripts/lib/colors.sh"
    cp "$REPO_ROOT/scripts/lib/logging.sh" "$FIXTURE/scripts/lib/logging.sh"
    chmod +x "$PUSH"

    cat > "$BIN/git" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$GIT_LOG"
case "$*" in
    "branch --show-current") printf '%s\n' "$STUB_BRANCH" ;;
    "fetch origin $STUB_BRANCH") exit "${STUB_FETCH_BRANCH_EXIT:-0}" ;;
    "fetch origin $STUB_BASE_BRANCH") exit 0 ;;
    "fetch origin") exit 0 ;;
    "show-ref --verify --quiet refs/remotes/origin/$STUB_BASE_BRANCH") exit 0 ;;
    "show-ref --verify --quiet refs/remotes/origin/main") exit 0 ;;
    "show-ref --verify --quiet refs/remotes/origin/master") exit 1 ;;
    "ls-remote origin refs/heads/$STUB_BRANCH")
        if [[ -n "${STUB_REMOTE_SHA:-}" ]]; then
            printf '%s\trefs/heads/%s\n' "$STUB_REMOTE_SHA" "$STUB_BRANCH"
        fi
        exit "${STUB_LSREMOTE_EXIT:-0}" ;;
    "cherry HEAD "*)
        [[ -n "${STUB_CHERRY_OUTPUT:-}" ]] && printf '%s\n' "$STUB_CHERRY_OUTPUT"
        exit 0 ;;
    "cat-file -e "*)
        exit "${STUB_CATFILE_EXIT:-0}" ;;
    "merge-base --is-ancestor "*)
        if [[ -e "$REBASE_MARKER" ]]; then
            exit "${STUB_ANCESTOR_POST_EXIT:-0}"
        else
            exit "${STUB_ANCESTOR_PRE_EXIT:-0}"
        fi ;;
    "merge-base origin/$STUB_BASE_BRANCH HEAD") printf '%s\n' "$STUB_MERGE_BASE" ;;
    "rev-parse origin/$STUB_BASE_BRANCH") printf '%s\n' "$STUB_BASE_SHA" ;;
    "rev-parse HEAD") printf '%s\n' "$STUB_LOCAL_SHA" ;;
    "rev-parse origin/$STUB_BRANCH") printf '%s\n' "$STUB_LOCAL_SHA" ;;
    "diff --quiet") exit 0 ;;
    "diff --cached --quiet") exit 0 ;;
    "rebase --autostash origin/$STUB_BASE_BRANCH")
        : > "$REBASE_MARKER"
        exit "${STUB_REBASE_EXIT:-0}" ;;
    "rebase --abort") exit 0 ;;
    "push "*) exit "${STUB_PUSH_EXIT:-0}" ;;
    *) printf 'Unexpected git invocation: %s\n' "$*" >&2; exit 2 ;;
esac
STUB
    chmod +x "$BIN/git"

    # BATS may run inside a pre-commit hook where git exports these; the stub
    # ignores them, but clear them so no real git state can leak into a test.
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
    export PATH="$BIN:$PATH"
    export GIT_LOG REBASE_MARKER
    export STUB_BRANCH="feat/push-test"
    export STUB_BASE_BRANCH="main"
    export STUB_BASE_SHA="base1111"
    export STUB_MERGE_BASE="base1111"
    export STUB_REMOTE_SHA="remote111"
    export STUB_LOCAL_SHA="local999"
    export STUB_ANCESTOR_PRE_EXIT=0
    export STUB_ANCESTOR_POST_EXIT=0
    export STUB_REBASE_EXIT=0
    export STUB_PUSH_EXIT=0
    export STUB_LSREMOTE_EXIT=0
    export STUB_FETCH_BRANCH_EXIT=0
    export STUB_CHERRY_OUTPUT=""
    export STUB_CATFILE_EXIT=0
    : > "$GIT_LOG"
}

@test "fast-forward push stays plain when the remote tip is an ancestor" {
    run "$PUSH"

    [ "$status" -eq 0 ]
    [[ "$output" == *"Pushed successfully"* ]]
    grep -q '^push -u origin feat/push-test$' "$GIT_LOG"
    ! grep -q 'force-with-lease' "$GIT_LOG"
}

@test "rebased branch pushes with the explicit-SHA lease" {
    export STUB_MERGE_BASE="old000"
    export STUB_ANCESTOR_POST_EXIT=1

    run "$PUSH"

    [ "$status" -eq 0 ]
    [[ "$output" == *"pushing with lease"* ]]
    grep -q '^rebase --autostash origin/main$' "$GIT_LOG"
    grep -q '^push --force-with-lease=feat/push-test:remote111 -u origin feat/push-test$' "$GIT_LOG"
    [[ "$output" == *"Pushed successfully"* ]]
}

@test "remote patches unknown to the local branch stop the flow before any rebase or push" {
    export STUB_CHERRY_OUTPUT="+ deadbeef"

    run "$PUSH"

    [ "$status" -eq 1 ]
    [[ "$output" == *"Refusing to rebase or force-push over remote work"* ]]
    ! grep -q '^rebase ' "$GIT_LOG"
    ! grep -q '^push ' "$GIT_LOG"
}

@test "a locally rewritten branch whose remote patches are present lease-pushes" {
    # The user rebased locally before running the tool: the remote tip is not
    # a SHA ancestor of HEAD (no tool rebase happens, so the is-ancestor check
    # reads the PRE exit), but every remote patch is present locally
    # (git cherry marks them -), so the guard must allow the lease push.
    export STUB_CHERRY_OUTPUT=$'- oldsha1\n- oldsha2'
    export STUB_ANCESTOR_PRE_EXIT=1
    export STUB_ANCESTOR_POST_EXIT=1

    run "$PUSH"

    [ "$status" -eq 0 ]
    [[ "$output" == *"pushing with lease"* ]]
    grep -q '^push --force-with-lease=feat/push-test:remote111 -u origin feat/push-test$' "$GIT_LOG"
    [[ "$output" == *"Pushed successfully"* ]]
}

@test "a missing remote tip object fails with the fetch error, not as divergence" {
    export STUB_CATFILE_EXIT=1

    run "$PUSH"

    [ "$status" -eq 1 ]
    [[ "$output" == *"is not present locally"* ]]
    [[ "$output" != *"Refusing to rebase or force-push over remote work"* ]]
    ! grep -q '^push ' "$GIT_LOG"
}

@test "a rejected lease stops with a manual-reconcile message and no retry" {
    export STUB_MERGE_BASE="old000"
    export STUB_ANCESTOR_POST_EXIT=1
    export STUB_PUSH_EXIT=1

    run "$PUSH"

    [ "$status" -eq 1 ]
    [[ "$output" == *"never auto-retry a rejected lease"* ]]
    [ "$(grep -c '^push ' "$GIT_LOG")" -eq 1 ]
}

@test "check-only validates without rebasing or pushing" {
    export STUB_MERGE_BASE="old000"

    run "$PUSH" --check-only

    [ "$status" -eq 0 ]
    [[ "$output" == *"Pre-push checks passed"* ]]
    [[ "$output" == *"deferred to the push phase"* ]]
    ! grep -q '^rebase ' "$GIT_LOG"
    ! grep -q '^push ' "$GIT_LOG"
    [ ! -e "$REBASE_MARKER" ]
}

@test "a branch with no remote ref pushes plain" {
    export STUB_REMOTE_SHA=""

    run "$PUSH"

    [ "$status" -eq 0 ]
    grep -q '^push -u origin feat/push-test$' "$GIT_LOG"
    ! grep -q 'force-with-lease' "$GIT_LOG"
}

@test "unreachable remote state fails closed before any push" {
    export STUB_LSREMOTE_EXIT=1

    run "$PUSH"

    [ "$status" -eq 1 ]
    [[ "$output" == *"Cannot push safely without knowing the remote tip"* ]]
    ! grep -q '^push ' "$GIT_LOG"
}

@test "a rebase conflict aborts and exits before any push" {
    export STUB_MERGE_BASE="old000"
    export STUB_REBASE_EXIT=1

    run "$PUSH"

    [ "$status" -eq 1 ]
    [[ "$output" == *"Rebase onto origin/main failed"* ]]
    grep -q '^rebase --abort$' "$GIT_LOG"
    ! grep -q '^push ' "$GIT_LOG"
}
