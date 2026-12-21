---
version: "1.0.0"
name: playwright-e2e
description: >
  Author and debug Playwright E2E, cross-browser WebKit/Firefox, PWA offline, axe WCAG, and Ladybird smoke specs.
  Not for Vitest unit/component tests (use vitest-react-testing) or manual exploratory QA (use dogfood).
category: quality
allowed-tools: Read Write Edit Bash Grep Glob
license: MIT
---

# Playwright E2E & Browser Conformance

Repo-tailored conventions for `apps/tests/` Playwright suites, PWA offline tests, accessibility audits, and opt-in Ladybird smoke checks.

## When to Use

- Writing or fixing specs under `apps/tests/*.spec.ts`.
- Debugging WebKit/Chromium/Firefox divergence, service-worker offline specs, axe WCAG assertions, or viewport regressions.
- Working on the Ladybird alpha smoke harness (`scripts/ladybird-smoke*`).

## Repo-Specific Guardrails

1. **Test isolation & `PLAYWRIGHT_MODE`:**
   Use `BASE_URL` / `PLAYWRIGHT_BASE_URL` (never hardcode production URLs). Run smoke tests via `pnpm test:e2e:smoke` (repo-root `playwright.config.ts`).
2. **Non-null assertions in Playwright specs:**
   `eslint.config.js` relaxes `@typescript-eslint/no-non-null-assertion` ONLY in `apps/tests/**/*.ts` because `await expect(box).not.toBeNull()` does not narrow TypeScript types for `box!.width`. Still assert non-null before dereferencing.
3. **No `readFileSync(new URL(..., import.meta.url))` in specs:**
   Trips Codacy's `security/detect-non-literal-fs-filename` rule. Use static imports or `path.join(__dirname, 'literal')`, and declare any package imported by `apps/tests/` in `apps/tests/package.json` so `pnpm knip` passes.
4. **Offline & PWA specs:**
   Wait for `navigator.serviceWorker.ready` and controller claim before toggling `context.setOffline(true)`; verify encrypted IndexedDB teardown on 401 auth loss.
5. **Accessibility & viewport matrix:**
   Assert WCAG 2.2 AA with `@axe-core/playwright`, keyboard navigation, focus traps, and reader panel mutual exclusivity across viewports defined in `apps/tests/viewport-matrix.ts`.
6. **Ladybird smoke verdict contract:**
   Keep fixture verdict (`pass`/`fail`/`unsupported`) separate from classification (`application-defect`/`alpha-instability`/`webdriver-unsupported`); every non-pass verdict increments failure count and fails the exit code.
7. **Live demo post-merge verification:**
   For live Render origin checks, probe `curl -sS -i https://do-epub-studio.onrender.com/api/health` first (see `.agents/AGENTS.md` and `dogfood`/`agent-browser`).

## Standard Commands

Run every Playwright command from the **repository root**, where
`playwright.config.ts` lives. The root config defines the project matrix
(desktop and mobile projects) and the local dev server. Invoking Playwright
through `pnpm --filter @do-epub-studio/e2e exec` changes the working directory
to `apps/tests`, misses the root config entirely, and silently drops the named
projects — a filtered command can list or pass cases while skipping viewport
coverage (issue #1660).

```bash
# Discovery only: list the cases the root matrix would run, per named project.
# Counts describe the current checkout only — never pin them in docs or tests.
pnpm exec playwright test apps/tests/reader-conformance.spec.ts --list

# Targeted run: execute one spec across the configured projects and server.
pnpm exec playwright test apps/tests/reader-conformance.spec.ts

# Smoke lane: the tagged @smoke subset through the root config.
pnpm test:e2e:smoke
```

Live-demo specs (`demo-live*.spec.ts`, `demo-preview.spec.ts`) remain explicit
opt-in: local lanes ignore them, and they run only in the live lane selected by
environment (`E2E_LIVE_URL` or `PLAYWRIGHT_PROJECT=live-demo`), never by
default.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "Chromium passes, so WebKit/Firefox don't need checking." | EPUB iframe pagination, CSP headers, and IndexedDB quota behavior diverge on WebKit; keep cross-browser assertions deterministic. |
| "I'll `test.skip` this flaky offline spec temporarily." | `AGENTS.md` Tier 1 forbids skipping tests for core permission, sync, or auth flows. Fix the SW readiness race instead. |
| "`readFileSync(new URL(...))` is fine in a test file." | Codacy runs across `apps/tests/` and flags `security/detect-non-literal-fs-filename`. Use static imports or literal `path.join`. |

## Red Flags

- [ ] `test.skip` on auth, permission, sync, or reader core E2E specs.
- [ ] Calling `context.setOffline(true)` before `navigator.serviceWorker.ready` resolves.
- [ ] Importing a package in `apps/tests/` that is not listed in `apps/tests/package.json` (breaks `pnpm knip`).
- [ ] Treating an `unsupported` Ladybird smoke verdict as a passing run.
