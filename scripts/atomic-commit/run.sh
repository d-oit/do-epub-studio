#!/usr/bin/env bash
# Atomic Commit Orchestrator - Main entry point
# Validates, commits, pushes, creates PR, and verifies CI
# Usage: ./run.sh [--message "type(scope): desc"] [--dry-run]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

DRY_RUN=false
MESSAGE=""
BODY=""
TIMEOUT="${ATOMIC_COMMIT_TIMEOUT:-1800}"
BASE_BRANCH="${ATOMIC_COMMIT_BASE_BRANCH:-main}"

# Source shared libs
# shellcheck source=scripts/lib/colors.sh
source "$REPO_ROOT/scripts/lib/colors.sh"
# shellcheck source=scripts/lib/logging.sh
source "$REPO_ROOT/scripts/lib/logging.sh" "atomic-commit"
# shellcheck source=scripts/lib/verify-outcome.sh
source "$REPO_ROOT/scripts/lib/verify-outcome.sh"

readonly E_SUCCESS=0
readonly E_QUALITY_GATE=2
readonly E_COMMIT=3
readonly E_PUSH=4
readonly E_PR_CREATE=5
readonly E_CHECKS=6

parse_args() {
    while [[ $# -gt 0 ]]; do
        case $1 in
            --message|-m)
                MESSAGE="$2"
                shift 2
                ;;
            --body|-b)
                BODY="$2"
                shift 2
                ;;
            --dry-run)
                DRY_RUN=true
                shift
                ;;
            --timeout)
                TIMEOUT="$2"
                shift 2
                ;;
            --base-branch)
                BASE_BRANCH="$2"
                shift 2
                ;;
            --help|-h)
                show_help
                exit 0
                ;;
            *)
                echo "Unknown option: $1"
                show_help
                exit 1
                ;;
        esac
    done
}

show_help() {
    cat << 'EOF'
Usage: run.sh [OPTIONS]

Atomic workflow: validate → commit → push → PR → verify

Options:
    -m, --message "MSG"     Commit subject (required)
    -b, --body "TEXT"       Commit body explaining WHY (required)
    --dry-run               Validate only, no commits or pushes
    --timeout SECONDS       Timeout for CI checks (default: 1800)
    --base-branch BRANCH    Target branch for PR (default: main)
    -h, --help              Show this help

Environment:
    ATOMIC_COMMIT_TIMEOUT           CI wait timeout in seconds
    ATOMIC_COMMIT_BASE_BRANCH       Target branch for PR

Error Codes:
    0   Success
    2   Quality gate failed
    3   Commit failed
    4   Push failed
    5   PR creation failed
    6   Checks failed/warnings found
EOF
}

CURRENT_PHASE=""
COMMIT_SHA=""
PR_NUMBER=""
PR_URL=""
START_TIME=""
ORIGINAL_BRANCH=""
ORIGINAL_SHA=""

set_phase() {
    CURRENT_PHASE="$1"
    log "Phase: $CURRENT_PHASE"
}

rollback_commit() {
    log "Rolling back commit (working tree preserved)..."
    # Use --soft so we ONLY undo the commit(s) made since ORIGINAL_SHA. The
    # index and working tree are left untouched, so unrelated uncommitted
    # changes are never destroyed. The rolled-back commit stays recoverable
    # via `git reflog`. (--hard here previously wiped the entire worktree.)
    if [[ -n "$ORIGINAL_SHA" ]]; then
        git reset --soft "$ORIGINAL_SHA" || true
    elif git rev-parse --verify HEAD~1 &>/dev/null; then
        git reset --soft HEAD~1 || true
    fi
}

rollback_push() {
    local branch
    branch=$(git branch --show-current)

    log "Rolling back push on $branch..."

    # Safety: only force-push if remote still equals the SHA we just pushed.
    # This prevents overwriting concurrent remote changes.
    git fetch origin "$branch" 2>/dev/null || true
    local remote_sha
    remote_sha=$(git rev-parse "origin/$branch" 2>/dev/null || echo "")

    if [[ -z "$COMMIT_SHA" ]]; then
        warn "No COMMIT_SHA recorded — cannot verify remote state"
        warn "Skipping push rollback to avoid overwriting remote history"
        return 1
    fi

    if [[ "$remote_sha" != "$COMMIT_SHA" ]]; then
        error "Remote has diverged from our pushed commit"
        error "Expected remote: ${COMMIT_SHA:0:8}"
        error "Actual remote:   ${remote_sha:0:8}"
        error "Skipping push rollback — resolve manually"
        return 1
    fi

    # Remote matches our commit — safe to roll back to original state
    if git push origin "+${ORIGINAL_SHA}:$branch" --force-with-lease 2>/dev/null; then
        log "Push rollback completed"
    else
        warn "Push rollback failed (may already be merged or protected)"
    fi
}

rollback_pr() {
    if [[ -z "$PR_NUMBER" ]]; then
        return 0
    fi

    log "Closing PR #$PR_NUMBER..."
    gh pr close "$PR_NUMBER" 2>/dev/null || warn "PR close failed"
}

run_phase() {
    local phase_name="$1"
    local script="$2"
    shift 2

    set_phase "$phase_name"

    if [[ "$DRY_RUN" == true ]] && [[ "$phase_name" != "PRE_COMMIT" ]]; then
        log "Dry run: skipping $phase_name"
        return 0
    fi

    if ! "$script" "$@"; then
        error "$phase_name failed"
        return 1
    fi
}

main() {
    parse_args "$@"

    cd "$REPO_ROOT"

    ORIGINAL_BRANCH=$(git branch --show-current)
# shellcheck disable=SC2034
    ORIGINAL_SHA=$(git rev-parse HEAD 2>/dev/null || echo "")
    START_TIME=$(date +%s)

    log "Starting atomic commit workflow"
    log "Branch: $ORIGINAL_BRANCH"
    log "Base branch: $BASE_BRANCH"
    log "Dry run: $DRY_RUN"
    echo ""

    # Idempotency: check if we already have an open PR for this branch
    if [[ "$DRY_RUN" != true ]]; then
        EXISTING_PR=$(gh pr list --head "$ORIGINAL_BRANCH" --json number,url --jq '.[0]' 2>/dev/null || echo "")
        if [[ -n "$EXISTING_PR" ]]; then
            EXISTING_PR_URL=$(echo "$EXISTING_PR" | jq -r '.url' 2>/dev/null || echo "unknown")
            EXISTING_PR_NUM=$(echo "$EXISTING_PR" | jq -r '.number' 2>/dev/null || echo "unknown")
            warn "Existing PR detected: #$EXISTING_PR_NUM ($EXISTING_PR_URL)"
            warn "Re-run will use existing PR. Clean up manually if this is unexpected."
        fi
    fi

    if ! run_phase "PRE_COMMIT" "$SCRIPT_DIR/validate.sh"; then
        exit $E_QUALITY_GATE
    fi

    if [[ "$DRY_RUN" == true ]]; then
        success "Dry run completed - all validations passed"
        exit $E_SUCCESS
    fi

    # Snapshot the validated staged tree hash so scripts/hooks/pre-commit can
    # skip re-running quality_gate.sh if framework hooks do not rewrite the index.
    local validated_tree=""
    validated_tree=$(git write-tree 2>/dev/null || echo "")

    if ! ATOMIC_COMMIT_VALIDATED_TREE="$validated_tree" run_phase "COMMIT" "$SCRIPT_DIR/commit.sh" --message "$MESSAGE" --body "$BODY"; then
        rollback_commit
        exit $E_COMMIT
    fi

    COMMIT_SHA=$(git rev-parse HEAD)
    log "Created commit: ${COMMIT_SHA:0:8}"

    if ! run_phase "PRE_PUSH" "$SCRIPT_DIR/push.sh" "--check-only"; then
        rollback_commit
        exit $E_PUSH
    fi

    if ! run_phase "PUSH" "$SCRIPT_DIR/push.sh"; then
        rollback_commit
        exit $E_PUSH
    fi

    local local_sha remote_sha
    local_sha=$(git rev-parse HEAD)
    remote_sha=$(git rev-parse "origin/$(git branch --show-current)" 2>/dev/null || echo "")

    if [[ "$local_sha" != "$remote_sha" ]]; then
        error "Push verification failed: local SHA != remote SHA"
        rollback_push
        rollback_commit
        exit $E_PUSH
    fi

    if ! run_phase "PR_CREATE" "$SCRIPT_DIR/create-pr.sh" "$BASE_BRANCH"; then
        rollback_push
        rollback_commit
        exit $E_PR_CREATE
    fi

    # Get PR info — may already exist from idempotency check
    PR_URL=$(gh pr view --json url -q '.url' 2>/dev/null || echo "")
    PR_NUMBER=$(gh pr view --json number -q '.number' 2>/dev/null || echo "")

    if [[ -z "$PR_URL" ]]; then
        error "Failed to get PR URL"
        rollback_push
        rollback_commit
        exit $E_PR_CREATE
    fi

    success "Created PR: $PR_URL"

    # verify.sh distinguishes a real failure (1) from an inconclusive run (2:
    # deadline reached, no checks, or GitHub unreachable). Only a real failure
    # may destroy work — closing a healthy PR and force-pushing its branch back
    # cost two PRs their review state before this split.
    set_phase "VERIFY"
    VERIFY_EXIT=0
    "$SCRIPT_DIR/verify.sh" "$PR_NUMBER" "$TIMEOUT" || VERIFY_EXIT=$?

    case "$(decide_verify_action "$VERIFY_EXIT" "${EXISTING_PR:-}")" in
        passed)
            ;;
        rollback)
            error "CI checks failed"
            rollback_pr
            rollback_push
            rollback_commit
            exit $E_CHECKS
            ;;
        preserve)
            error "CI checks failed on existing PR #$PR_NUMBER"
            warn "Leaving the existing PR, pushed commit, and branch in place."
            warn "Fix the failed check and push an update; nothing was rolled back."
            exit $E_CHECKS
            ;;
        *)
            warn "CI verification was INCONCLUSIVE (verify exit $VERIFY_EXIT)"
            warn "The commit and PR are left in place; nothing was rolled back."
            warn "Check the PR and merge manually when its checks settle."
            exit $E_CHECKS
            ;;
    esac

    set_phase "REPORT"

    local end_time duration
    end_time=$(date +%s)
    duration=$((end_time - START_TIME))

    echo ""
    success "═════════════════════════════════════════════════════════════════"
    success "║  Atomic Commit Workflow COMPLETED SUCCESSFULLY                  ║"
    success "═════════════════════════════════════════════════════════════════"
    echo ""
    echo "  Commit:     ${COMMIT_SHA:0:8}"
    echo "  PR:         $PR_URL"
    echo "  Duration:   ${duration}s"
    echo ""
    echo "  Next steps:"
    echo "    - Review the PR at the URL above"
    echo "    - Merge when ready (squash recommended)"
    echo ""

    exit $E_SUCCESS
}

main "$@"
