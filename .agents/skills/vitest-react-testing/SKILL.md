---
version: "1.0.0"
name: vitest-react-testing
description: >
  Write and debug Vitest + React 19 Testing Library suites in this repo. Handles act() warning guards,
  vi.hoisted() mocks, fork-pool memory limits, and coverage floors. Not for Playwright browser E2E (use playwright-e2e).
category: quality
allowed-tools: Read Write Edit Bash Grep Glob
license: MIT
---

# Vitest & React 19 Testing

Repo-tailored guardrails for Vitest 4 + React 19 + jsdom unit and component tests across `apps/*` and `packages/*`.

## When to Use

- Authoring or debugging `.test.ts` / `.test.tsx` files in `apps/web`, `apps/worker`, or `packages/*`.
- Fixing React `act(...)` warning guard failures, Vitest fork OOMs, mock-hoisting errors, or coverage regressions.

## Repo-Specific Traps (`agents-docs/LEARNINGS.md`)

1. **Unstable hook mocks cause infinite `useEffect` loops:**
   Never write `useTranslation: () => ({ t: (k) => k })` inline — returning a new `t` each render re-triggers `useCallback(..., [t])` + `useEffect([load])` forever. Hoist one module-level `stableT` function and reuse it.
2. **React 19 `act(...)` warning guard (`apps/web/src/test-utils/react-warning-guard.ts`):**
   Warnings are tracked per test file via `expect.getState().testPath` and fail in `afterAll`. Flush async state updates with `await waitFor(...)` or `findBy*` rather than raw `setTimeout(0)`.
3. **`vi.mock()` hoisting in Vitest 4:**
   Any variable referenced inside a `vi.mock()` factory MUST be declared with `vi.hoisted(() => ({ ... }))`.
4. **Never run heavy Vitest suites concurrently (`AGENTS.md` Tier 2 #13):**
   Parallel Vitest processes crash worker forks with phantom `Worker exited unexpectedly`. Serialize runs and use `NODE_OPTIONS="--max-old-space-size=8192"` on large fork suites.
5. **`mockClear()` vs `mockReset()`:**
   `mockReset()` wipes default implementations and breaks subsequent tests unless you re-seed them in `beforeEach`; use `mockClear()` to clear call history while preserving default stubs.
6. **ESLint rules in unit tests:**
   `@typescript-eslint/no-non-null-assertion` and `@typescript-eslint/unbound-method` stay `'error'` in unit tests. Narrow elements explicitly instead of `arr[0]!`, and assert on stored mock variables (`expect(mockWriteText)`) instead of unbound object methods (`expect(navigator.clipboard.writeText)`).
7. **Coverage single source of truth (`coverage-thresholds.json`):**
   Never hardcode numbers in `vitest.config.ts` or docs; keep `import coverageThresholds from '../../coverage-thresholds.json' with { type: 'json' };` and validate with `bash scripts/validate-coverage-parity.sh`.

## Standard Commands

```bash
# Single test file with scoped coverage
pnpm --filter @do-epub-studio/web exec vitest run src/path/to/file.test.tsx \
  --coverage --coverage.include="src/path/to/file.ts"

# Full workspace coverage (serialized via --concurrency=1)
pnpm test:coverage
```

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "I'll run `web` and `worker` Vitest in two terminals to save time." | Concurrent Vitest fork pools exhaust memory and fail with phantom `Worker exited unexpectedly` (Tier 2 #13). Always serialize. |
| "Adding `await new Promise(r => setTimeout(r, 0))` flushes effects." | Raw timers race with microtasks and fail the React warning guard; use `findBy*` or `waitFor`. |
| "Inline `useTranslation: () => ({ t: k => k })` is concise." | A fresh `t` identity every render triggers infinite `useEffect` loops whenever components depend on `t`. Hoist a stable function. |

## Red Flags

- [ ] Two Vitest runs executing concurrently in separate shells.
- [ ] `useTranslation` or store mocks returning fresh function/object references per render.
- [ ] Hardcoded numeric thresholds in `vitest.config.ts` instead of `coverage-thresholds.json`.
- [ ] Unbounded `arr[0]!` assertions or unbound method expectations in `.test.tsx` files.
