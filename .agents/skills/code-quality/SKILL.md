---
version: "1.0.0"
name: code-quality
description: >
  Review and improve inline code quality. Activate for code smells,
  refactoring, DRY violations, and best-practice fixes in active files.
category: quality
allowed-tools: Read Write Edit Glob Grep Bash
license: MIT
---

# Code Quality Reviewer

Review and improve inline code patterns. Operates at the file/function level
—not at the PR or diff level (use `code-review-assistant` for that).

## Quick Check

- [ ] No magic numbers (use named constants)
- [ ] Functions under 50 lines
- [ ] DRY principle followed
- [ ] Error handling implemented
- [ ] Tests cover edge cases
- [ ] No code smells

## When to Use

- Refactoring a function you're actively editing
- Fixing code smells in the current file
- Identifying DRY violations in new code
- Pre-write quality check before committing a file
- Legacy code modernization at the function level

## When NOT to Use

- Cross-file or PR-level review → use `code-review-assistant`
- Finding comes from Codacy static analysis CI → use `codacy`
- Coordinating multiple fix agents across a PR → use `pr-review-fix`

## Core Principles

### DRY

Extract duplicated logic into shared functions or constants.

### Single Responsibility

Each function should do one thing well. Split functions that validate, save, and notify.

### No Magic Numbers

Use named constants instead of bare numbers like `30000`.

## Code Smells

### Bloaters

- Long Method (>50 lines)
- Large Class (>300 lines)
- Long Parameter List (>4 params)

### Dispensables

- Duplicate Code
- Dead Code
- Speculative Generality

### Couplers

- Feature Envy
- Message Chains (obj.getX().getY())

## Quality Criteria

- [ ] No magic numbers
- [ ] Functions under 50 lines
- [ ] DRY followed
- [ ] Error handling complete
- [ ] Tests cover edge cases
- [ ] No code smells

## Issue Closure

- Fix every actionable issue this review surfaces, including warnings and pre-existing/unrelated findings; scope and ownership are not exemptions.
- Use the matching domain skill for cross-file, security, or test findings; keep each repair minimal and root-cause-based.
- Never suppress a diagnostic, weaken a sensor, or skip a test to get green. If an external blocker makes resolution impossible, report exact evidence and leave the task incomplete.
- Use the path/profile selector and recorded do-harness verification described in `agents-docs/HARNESS-WORKFLOW.md`; a clean partial run is not release evidence.

## Best Practices

### DO

- Use named constants
- Write small functions
- Handle errors explicitly
- Write edge case tests
- Follow language idioms

### DON'T

- Copy-paste code
- Ignore compiler warnings
- Skip error handling
- Mix abstraction levels
- Use raw regex on untrusted input — MUST use `matchBounded`/`testBounded`/`matchAllBounded` from `@do-epub-studio/shared`
- Assume local `pnpm lint` covers all configs — Codacy covers root-level configs (`vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`) that local ESLint does not
- Add `@typescript-eslint/*` rules to a bare `{ files, rules }` override block that lacks `plugins` — this crashes ESLint in every package that inherits the root config. ESLint flat-config rule: a plugin's rules can only be referenced in a config object that also declares that plugin. To **uniformly enforce** a `@typescript-eslint` rule (including in tests), set it in the main config object (which already declares `plugins`). To **relax** for tests, add `'off'` to the test-files override. Never re-declare `'error'` in a plugin-less override.
- Run `pnpm --filter <one-package> lint` as the final lint check after touching `eslint.config.js` — always run `pnpm lint` (via Turborepo, all packages) since root config changes affect every package
- Use `Record<string, string>` + bracket access in test translation mocks — triggers both `security/detect-object-injection` (ESLint) and `useQwikValidLexicalScope` (Biome). Use `Map<string, string>` with `.get(key)` and wrap `t` with `vi.fn()` instead.
- Leave module-scope `const fn = () => ...` unwrapped in test files — triggers Biome `useQwikValidLexicalScope`. Wrap with `vi.fn()`.

## Impeccable (UI files only)

For UI component files, `npx impeccable detect` runs deterministic design quality checks (44 rules). This is separate from code quality — it catches design anti-patterns, not code smells. See `DESIGN.md` for project design language.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "The duplicated block is only a few lines, extracting it is over-engineering." | DRY is a core principle here: duplicated logic goes into a shared function or constant, there is no size threshold. |
| "This function validates, saves, and notifies, but it's one workflow." | Single Responsibility: split functions that validate, save, and notify. Bloaters are code smells — Long Method (>50 lines), Long Parameter List (>4 params). |
| "`30000` is obvious from context." | No magic numbers: use a named constant. Bare literals are flagged by both Quick Check and Quality Criteria. |
| "`pnpm --filter <pkg> lint` passed, so my root `eslint.config.js` change is fine." | Root config changes affect every package — run `pnpm lint` (Turborepo, all packages). Codacy also lints root-level `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts` that local ESLint skips. |
| "A test translation mock is simplest as `Record<string, string>` with bracket access." | Triggers `security/detect-object-injection` (ESLint) and `useQwikValidLexicalScope` (Biome). Use `Map<string, string>` with `.get(key)` and wrap `t` with `vi.fn()`. |

## Red Flags

- [ ] New regex on untrusted input instead of `matchBounded`/`testBounded`/`matchAllBounded` from `@do-epub-studio/shared`.
- [ ] A function over 50 lines or over 4 parameters that "does one workflow" (validate + save + notify).
- [ ] Bare numeric literals inline (e.g. `30000`) instead of a named constant.
- [ ] `@typescript-eslint/*` rule set to `'error'` in an override block that lacks `plugins` — crashes ESLint in every package inheriting the root config.
- [ ] `Record<string, string>` + `obj[key]` in a test translation mock, or module-scope `const fn = () => ...` left unwrapped in a test file.
- [ ] Lint verified only with `pnpm --filter <pkg> lint` after touching `eslint.config.js`.
