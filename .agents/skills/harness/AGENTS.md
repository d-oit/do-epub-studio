# Harness Skill Learnings

- `do-harness status --set verification` compares the complete sensor set; evidence recorded with `--changed` can be immediately stale for sensors skipped by path matching. Run strict verification without `--changed` before requiring fresh status.
- `do-harness pr ready <PR>` blocks reading stdin in non-interactive shells — always redirect `< /dev/null` or it hangs with zero output (mimics a network hang; `pr sweep` does not have this problem).
- `do-harness pr sweep` / `pr ready` treat bot issue-comments (PR Lens sticky notes, Performance Reports) as conversation items "needing triage" that block merge authorization even when checks are green. Record `do-harness pr disposition <PR> issue-comment:<id> --decision non-actionable --head <full-sha> --reason <why>` (bound to the current head), then re-run `pr ready < /dev/null` for the MERGE_ALLOWED receipt before merging.
