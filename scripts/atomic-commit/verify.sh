#!/usr/bin/env bash
# Phase 6: VERIFY - Wait for CI checks
# Polls GitHub checks with timeout using structured JSON output.
# Usage: verify.sh [pr-number] [timeout-seconds]
#
# Exit codes (the orchestrator branches on these; only 1 may destroy work):
#   0  every check passed
#   1  at least one check failed
#   2  inconclusive — the deadline passed, no checks ever appeared, or GitHub
#      could not be queried. The PR and branch are left untouched; the operator
#      decides. Treating these as failures closed healthy PRs and force-pushed
#      their branches back.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

PR_NUMBER="${1:-}"
TIMEOUT="${2:-1800}"
BASE_POLL_INTERVAL=10
MAX_POLL_INTERVAL=60
# How long to wait for the FIRST check run to appear before declaring the PR
# has no CI status. GitHub Actions registers checks asynchronously and can
# exceed 60s on a freshly created PR — a hardcoded 60s here rolled back good
# PRs. Override with ATOMIC_COMMIT_NO_CHECKS_GRACE (seconds).
NO_CHECKS_GRACE="${ATOMIC_COMMIT_NO_CHECKS_GRACE:-300}"
# A hung `gh` call must not stall the poll loop indefinitely; treat a slow API
# as "no data this round" instead.
GH_CALL_TIMEOUT="${ATOMIC_COMMIT_GH_TIMEOUT:-60}"
# Optional comma-separated list of non-required external check names to ignore
# while waiting (e.g. ATOMIC_COMMIT_IGNORED_CHECKS="UI Tests"). Empty by default
# so every check is counted unless explicitly opted out.
IGNORED_CHECKS="${ATOMIC_COMMIT_IGNORED_CHECKS:-}"
# Consecutive `gh pr checks` invocation failures before failing inconclusive
# early instead of silently waiting out NO_CHECKS_GRACE.
MAX_GH_ERRORS="${ATOMIC_COMMIT_MAX_GH_ERRORS:-3}"

is_ignored_check() {
    local check_name="$1"
    [[ -z "$IGNORED_CHECKS" ]] && return 1
    local IFS=','
    local item
    for item in $IGNORED_CHECKS; do
        # Trim leading/trailing whitespace around comma-separated entries.
        item="${item#"${item%%[![:space:]]*}"}"
        item="${item%"${item##*[![:space:]]}"}"
        if [[ -n "$item" && "$item" == "$check_name" ]]; then
            return 0
        fi
    done
    return 1
}

# Source shared libs
# shellcheck source=scripts/lib/colors.sh
source "$REPO_ROOT/scripts/lib/colors.sh"
# shellcheck source=scripts/lib/logging.sh
source "$REPO_ROOT/scripts/lib/logging.sh" verify

cd "$REPO_ROOT"

# Capture owner/repo once so subsequent `gh` queries keep working even if the
# caller's working directory becomes unavailable (scripts/AGENTS.md).
REPO_NWO="${ATOMIC_COMMIT_REPO:-}"
if [[ -z "$REPO_NWO" ]]; then
    REPO_NWO=$(timeout "$GH_CALL_TIMEOUT" gh repo view --json nameWithOwner --jq '.nameWithOwner' 2>/dev/null || echo "")
fi
GH_REPO_ARGS=()
if [[ "$REPO_NWO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
    GH_REPO_ARGS=(--repo "$REPO_NWO")
fi

if [[ -z "$PR_NUMBER" ]]; then
    PR_NUMBER=$(gh pr view "${GH_REPO_ARGS[@]}" --json number --jq '.number' 2>/dev/null || echo "")
fi

if [[ -z "$PR_NUMBER" ]]; then
    error "No PR number provided and cannot detect from current branch"
    exit 1
fi

log "Monitoring PR #$PR_NUMBER"
log "Timeout: ${TIMEOUT}s"
log "Poll interval: ${BASE_POLL_INTERVAL}s (exponential backoff up to ${MAX_POLL_INTERVAL}s)"
if [[ -n "$IGNORED_CHECKS" ]]; then
    log "Ignoring non-required checks: $IGNORED_CHECKS"
fi
echo ""

START_TIME=$(date +%s)
POLL_INTERVAL=$BASE_POLL_INTERVAL
SLEPT_TOTAL=0
CLOCK_WARNED=0
CONSECUTIVE_GH_ERRORS=0
GH_ERR_FILE=$(mktemp)
trap 'rm -f "$GH_ERR_FILE"' EXIT

while true; do
    CURRENT_TIME=$(date +%s)
    ELAPSED=$((CURRENT_TIME - START_TIME))

    # A wall-clock jump (host suspend/resume under WSL, NTP step) inflates
    # ELAPSED past what the loop actually waited; surface it instead of blaming
    # the PR.
    if [[ $CLOCK_WARNED -eq 0 ]] && [[ $((ELAPSED - SLEPT_TOTAL)) -gt 300 ]]; then
        warn "Wall clock advanced $((ELAPSED - SLEPT_TOTAL))s beyond the polled time — clock jump?"
        CLOCK_WARNED=1
    fi

    if [[ $ELAPSED -gt $TIMEOUT ]]; then
        error "Deadline reached while checks were still pending (${TIMEOUT}s budget)"
        error "This is INCONCLUSIVE, not a failure: the PR and branch are left as they are."
        error "Check manually:"
        timeout "$GH_CALL_TIMEOUT" gh pr checks "$PR_NUMBER" "${GH_REPO_ARGS[@]}" 2>&1 || true
        timeout "$GH_CALL_TIMEOUT" gh pr view "$PR_NUMBER" "${GH_REPO_ARGS[@]}" --json url --jq '.url' 2>/dev/null || true
        exit 2
    fi

    # Use fields supported by the installed GitHub CLI. `conclusion` and
    # `status` are GraphQL fields exposed by `gh pr view`, but are not valid
    # `gh pr checks --json` fields; `bucket` is the stable pass/fail/pending/
    # skipping classification for this command.
    : > "$GH_ERR_FILE"
    GH_EXIT=0
    CHECKS_JSON=$(timeout "$GH_CALL_TIMEOUT" gh pr checks "$PR_NUMBER" "${GH_REPO_ARGS[@]}" --json name,state,bucket 2>"$GH_ERR_FILE") || GH_EXIT=$?
    # `gh pr checks` exits 8 when checks are pending and 1 when a check failed,
    # while still printing valid JSON to stdout. Only treat non-zero exits as
    # transport/auth errors when stdout is not a valid JSON array.
    if [[ $GH_EXIT -ne 0 ]] && ! jq -e 'type == "array"' >/dev/null 2>&1 <<<"$CHECKS_JSON"; then
        GH_ERR_TEXT=$(tr '\n' ' ' < "$GH_ERR_FILE" | sed -E 's/[[:space:]]+/ /g; s/^ //; s/ $//')
        CONSECUTIVE_GH_ERRORS=$((CONSECUTIVE_GH_ERRORS + 1))
        warn "gh pr checks exited $GH_EXIT (${CONSECUTIVE_GH_ERRORS}/${MAX_GH_ERRORS}): ${GH_ERR_TEXT:-no stderr}"
        CHECKS_JSON="[]"
        if [[ $CONSECUTIVE_GH_ERRORS -ge $MAX_GH_ERRORS ]]; then
            error "gh pr checks failed $CONSECUTIVE_GH_ERRORS consecutive times — stopping early."
            error "INCONCLUSIVE: the PR and branch are left as they are."
            exit 2
        fi
    else
        CONSECUTIVE_GH_ERRORS=0
    fi

    # Parse check states
    PENDING_COUNT=0
    FAILED_COUNT=0
    SUCCESS_COUNT=0
    IGNORED_COUNT=0
    TOTAL_COUNT=0

    while IFS='|' read -r name state bucket; do
        [[ -z "$name" ]] && continue
        if is_ignored_check "$name" && [[ "$bucket" == "pending" || "$bucket" == "skipping" ]]; then
            IGNORED_COUNT=$((IGNORED_COUNT + 1))
            continue
        fi
        TOTAL_COUNT=$((TOTAL_COUNT + 1))

        case "$bucket" in
            pending)
                PENDING_COUNT=$((PENDING_COUNT + 1))
                ;;
            fail)
                FAILED_COUNT=$((FAILED_COUNT + 1))
                ;;
            pass|skipping)
                SUCCESS_COUNT=$((SUCCESS_COUNT + 1))
                ;;
            *)
                # Fail closed for an unknown bucket or a future CLI value.
                case "$state" in
                    SUCCESS|NEUTRAL|SKIPPED)
                        SUCCESS_COUNT=$((SUCCESS_COUNT + 1))
                        ;;
                    *)
                        FAILED_COUNT=$((FAILED_COUNT + 1))
                        ;;
                esac
                ;;
        esac
    done < <(echo "$CHECKS_JSON" | jq -r '.[] | "\(.name)|\(.state)|\(.bucket)"' 2>/dev/null || true)

    # Show progress
    if [[ $TOTAL_COUNT -gt 0 ]]; then
        if [[ $IGNORED_COUNT -gt 0 ]]; then
            log "Checks: $SUCCESS_COUNT passed, $FAILED_COUNT failed, $PENDING_COUNT pending, $IGNORED_COUNT ignored (${ELAPSED}s elapsed)"
        else
            log "Checks: $SUCCESS_COUNT passed, $FAILED_COUNT failed, $PENDING_COUNT pending (${ELAPSED}s elapsed)"
        fi
    else
        log "No checks found... (${ELAPSED}s elapsed)"
    fi

    # Determine outcome
    if [[ $FAILED_COUNT -gt 0 ]]; then
        error "Checks failed!"
        echo ""
        timeout "$GH_CALL_TIMEOUT" gh pr checks "$PR_NUMBER" "${GH_REPO_ARGS[@]}" 2>&1 || true
        exit 1
    fi

    if [[ $PENDING_COUNT -eq 0 ]] && [[ $TOTAL_COUNT -gt 0 ]]; then
        # All checks completed, none failed
        log "All $TOTAL_COUNT check(s) passed"
        break
    fi

    if [[ $TOTAL_COUNT -eq 0 ]] && [[ $ELAPSED -gt $NO_CHECKS_GRACE ]]; then
        error "No CI checks detected after ${NO_CHECKS_GRACE}s"
        error "This PR has no CI status — cannot verify checks passed"
        error "Ensure CI is configured for this repository and branch"
        error "Override the grace window with ATOMIC_COMMIT_NO_CHECKS_GRACE (seconds)"
        error "INCONCLUSIVE: the PR and branch are left as they are."
        exit 2
    fi

    # Exponential backoff with max cap
    sleep "$POLL_INTERVAL"
    SLEPT_TOTAL=$((SLEPT_TOTAL + POLL_INTERVAL))
    POLL_INTERVAL=$((POLL_INTERVAL * 2))
    if [[ $POLL_INTERVAL -gt $MAX_POLL_INTERVAL ]]; then
        POLL_INTERVAL=$MAX_POLL_INTERVAL
    fi
done

echo ""
success "═════════════════════════════════════════════════════════════════"
success "  All CI Checks PASSED"
success "═════════════════════════════════════════════════════════════════"
echo ""

PR_URL=$(timeout "$GH_CALL_TIMEOUT" gh pr view "$PR_NUMBER" "${GH_REPO_ARGS[@]}" --json url --jq '.url' 2>/dev/null || echo "")
success "PR ready: $PR_URL"

exit 0
