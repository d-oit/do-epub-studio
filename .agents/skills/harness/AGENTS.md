# Harness Skill Learnings

- `do-harness status --set verification` compares the complete sensor set; evidence recorded with `--changed` can be immediately stale for sensors skipped by path matching. Run strict verification without `--changed` before requiring fresh status.
