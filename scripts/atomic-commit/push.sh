#!/usr/bin/env bash
# Phase 3 & 4: PRE_PUSH and PUSH - Remote sync and upload
# Checks remote sync status, handles rebasing, pushes to origin
# Usage: push.sh [--check-only]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

CHECK_ONLY=false
if [[ "${1:-}" == "--check-only" ]]; then
    CHECK_ONLY=true
fi

# Source shared libs
# shellcheck source=scripts/lib/colors.sh
source "$REPO_ROOT/scripts/lib/colors.sh"
# shellcheck source=scripts/lib/logging.sh
source "$REPO_ROOT/scripts/lib/logging.sh" push

cd "$REPO_ROOT"

CURRENT_BRANCH=$(git branch --show-current)
BASE_BRANCH="${ATOMIC_COMMIT_BASE_BRANCH:-main}"

log "Branch: $CURRENT_BRANCH"
log "Base branch: $BASE_BRANCH"

log "Fetching from origin..."
if ! git fetch origin "$BASE_BRANCH" 2>/dev/null && ! git fetch origin 2>/dev/null; then
    error "Failed to fetch from origin"
    error "Check network connection and remote URL"
    exit 1
fi

# Determine actual base branch
if ! git show-ref --verify --quiet "refs/remotes/origin/$BASE_BRANCH" 2>/dev/null; then
    if git show-ref --verify --quiet refs/remotes/origin/main 2>/dev/null; then
        BASE_BRANCH="main"
    elif git show-ref --verify --quiet refs/remotes/origin/master 2>/dev/null; then
        BASE_BRANCH="master"
    else
        error "Cannot determine base branch"
        error "Set ATOMIC_COMMIT_BASE_BRANCH or ensure origin/main exists"
        exit 1
    fi
fi

log "Using base branch: origin/$BASE_BRANCH"

# Capture the remote branch's actual tip for the push lease (AGENTS.md TIER 1:
# rewritten branches are pushed with an explicit expected-remote-SHA lease).
# The fetch refreshes the tracking ref and guarantees the tip object exists
# locally so the ancestry guard below can evaluate it; ls-remote is the
# authoritative answer on whether the remote branch exists at all.
git fetch origin "$CURRENT_BRANCH" 2>/dev/null || true
if ! REMOTE_BRANCH_SHA=$(git ls-remote origin "refs/heads/$CURRENT_BRANCH" 2>/dev/null | awk 'NR==1 {print $1}'); then
    error "Failed to query origin/$CURRENT_BRANCH"
    error "Cannot push safely without knowing the remote tip"
    exit 1
fi

# If the remote tip object is not present locally, the fetch above failed:
# fail with that real error instead of letting the guard below misreport a
# missing object as remote divergence.
if [[ -n "$REMOTE_BRANCH_SHA" ]] && ! git cat-file -e "$REMOTE_BRANCH_SHA" 2>/dev/null; then
    error "Remote tip ${REMOTE_BRANCH_SHA:0:8} is not present locally — the fetch of origin/$CURRENT_BRANCH failed"
    error "Check network connection and remote URL, then retry"
    exit 1
fi

# Guard (runs BEFORE any rebase): refuse only when the remote tip holds
# commits whose PATCH is absent locally. SHA ancestry alone would also fire
# for a branch the user already rewrote locally (old SHAs gone, patches
# present) — which is exactly the authorized lease-push flow — so compare by
# patch id (git cherry) instead of by ancestry. `git cherry HEAD <tip>` lists
# commits reachable from the tip but not from HEAD, marking each + (patch
# absent locally) or - (patch present); any + means unknown remote work.
# STOP and reconcile manually instead (AGENTS.md TIER 1: never force over a
# moved remote head, never auto-retry a rejected lease).
if [[ -n "$REMOTE_BRANCH_SHA" ]]; then
    UNKNOWN_REMOTE_PATCHES=$(git cherry HEAD "$REMOTE_BRANCH_SHA" 2>/dev/null | grep -c '^+ ' || true)
    if [[ "$UNKNOWN_REMOTE_PATCHES" -gt 0 ]]; then
        error "origin/$CURRENT_BRANCH has $UNKNOWN_REMOTE_PATCHES commit(s) whose patch is not in the local branch"
        error "Refusing to rebase or force-push over remote work."
        error "Reconcile manually first: git fetch origin $CURRENT_BRANCH && git log HEAD..origin/$CURRENT_BRANCH"
        exit 1
    fi
fi

log "Checking branch sync status..."

MERGE_BASE=$(git merge-base "origin/$BASE_BRANCH" HEAD 2>/dev/null || true)
ORIGIN_BASE_SHA=$(git rev-parse "origin/$BASE_BRANCH" 2>/dev/null || true)

if [[ -z "$MERGE_BASE" ]] || [[ -z "$ORIGIN_BASE_SHA" ]]; then
    error "Failed to determine merge base"
    exit 1
fi

if [[ "$MERGE_BASE" != "$ORIGIN_BASE_SHA" ]]; then
    warn "Local branch is behind origin/$BASE_BRANCH"
    warn "Remote has new commits that need to be incorporated"

    if [[ "$CHECK_ONLY" == true ]]; then
        # Check-only must stay side-effect free: the rebase runs in the real
        # push phase, after this preflight has validated the remote state.
        warn "Rebase onto origin/$BASE_BRANCH deferred to the push phase (check-only makes no changes)"
    else
        # Warn (but do not fail) if the working tree has uncommitted changes.
        # --autostash below safely sets them aside for the rebase and restores
        # them afterward, so unrelated in-progress work is never lost.
        if ! git diff --quiet || ! git diff --cached --quiet; then
            warn "Uncommitted changes detected — they will be autostashed during the rebase"
        fi

        log "Rebasing onto origin/$BASE_BRANCH (autostash)..."
        # --autostash stashes uncommitted changes before rebasing and reapplies
        # them after. This replaces the old temp-branch probe, which ran a real
        # rebase against a dirty tree, swallowed stderr, and misreported a
        # "rebase refused (dirty tree)" error as "Rebase would have conflicts".
        # On a genuine conflict, --abort restores the branch and the stash.
        if ! git rebase --autostash "origin/$BASE_BRANCH"; then
            error "Rebase onto origin/$BASE_BRANCH failed (conflict)."
            error "The branch has been restored to its pre-rebase state."
            error "Retry manually: git pull --rebase origin $BASE_BRANCH"
            git rebase --abort 2>/dev/null || true
            exit 1
        fi

        success "Rebased successfully"
    fi
fi

# A rebase (or any local rewrite) can leave the remote tip outside the local
# history; that push needs the TIER 1 lease. The pre-rebase patch guard above
# already proved the remote tip holds no patch absent locally, so the guard
# plus the explicit-SHA lease replaces --force-if-includes, which would
# false-reject rebases that drop commits whose patch is already upstream.
NEEDS_FORCE=false
if [[ -n "$REMOTE_BRANCH_SHA" ]] && ! git merge-base --is-ancestor "$REMOTE_BRANCH_SHA" HEAD 2>/dev/null; then
    NEEDS_FORCE=true
fi

if [[ "$CHECK_ONLY" == true ]]; then
    success "Pre-push checks passed"
    exit 0
fi

log "Pushing to origin/$CURRENT_BRANCH..."

if [[ "$NEEDS_FORCE" == true ]]; then
    log "Local history was rewritten — pushing with lease (expected remote ${REMOTE_BRANCH_SHA:0:8})"
    if ! git push --force-with-lease="$CURRENT_BRANCH:$REMOTE_BRANCH_SHA" -u origin "$CURRENT_BRANCH" 2>&1; then
        error "Lease push failed — the remote branch moved since it was queried"
        error "STOP: reconcile manually per AGENTS.md TIER 1; never auto-retry a rejected lease"
        exit 1
    fi
else
    if ! git push -u origin "$CURRENT_BRANCH" 2>&1; then
        error "Push failed"
        error "Check remote permissions and network connection"
        exit 1
    fi
fi

LOCAL_SHA=$(git rev-parse HEAD)
REMOTE_SHA=$(git rev-parse "origin/$CURRENT_BRANCH" 2>/dev/null || echo "")

if [[ "$LOCAL_SHA" != "$REMOTE_SHA" ]]; then
    error "Push verification failed"
    error "Local SHA: ${LOCAL_SHA:0:8}"
    error "Remote SHA: ${REMOTE_SHA:0:8}"
    exit 1
fi

success "Pushed successfully: ${LOCAL_SHA:0:8}"

exit 0
