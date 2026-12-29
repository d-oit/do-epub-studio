# Impeccable Skill Learnings

- Native `impeccable update` replaces this vendored payload wholesale, deleting the repo's Markdown `agents/*.md` adapters, portable placeholders, and rule annotations. Run it only with isolated `HOME`/`IMPECCABLE_HOME`, three-way merge against the previous upstream tag, and recompute `skills-lock.json` from the final `SKILL.md` bytes.
- `scripts/harness/check-skill-references.mjs` checks absolute `.agents/skills/...` references but not relative Markdown links such as `reference/new-work.md` → `degraded/*.md`; audit those links separately and keep their targets present when upgrading this skill.
