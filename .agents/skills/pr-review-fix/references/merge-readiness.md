# PR Merge Readiness Checklist (Phase 10)

Run every step in order before merging. Never use `gh pr merge --auto` or `--admin`.

## Step 1 — Branch Up to Date with `main`

```bash
gh pr view "$PR" --json mergeStateStatus --jq '.mergeStateStatus'
# Must be CLEAN or MERGEABLE. If BEHIND:
git fetch origin main && git rebase origin/main
git push --force origin <branch>
```

## Step 2 — Resolve All Review Threads

```bash
gh api graphql -f query='{
  repository(owner: "OWNER", name: "REPO") {
    pullRequest(number: PR_NUMBER) {
      reviewThreads(first: 20) {
        nodes { id isResolved path line comments(first: 1) { nodes { body } } }
      }
    }
  }
}'
```

- **Real issue:** fix in code, push, reply with commit SHA, and resolve the thread.
- **False positive** (e.g., OwlWatch flagging plan markdown as live code): reply explaining why and resolve via GraphQL:

```bash
gh api graphql -f query='mutation {
  resolveReviewThread(input: {threadId: "THREAD_ID"}) { thread { isResolved } }
}'
```

## Step 3 — Chromatic Visual Baselines

If CSS, ARIA, or component roles changed, inspect Chromatic's `UI Tests` check link and accept expected baselines when required.

## Step 4 — Final Squash Merge

```bash
gh pr checks "$PR"
gh pr merge "$PR" --squash --delete-branch
```
