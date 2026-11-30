---
version: "1.0.0"
name: vite-bundle-budgets
description: >
  Manage Vite 8/Rolldown chunking, .performance-budgets.json limits, bundle-baseline.json, and the 25 MiB
  Cloudflare Pages per-file cap. Not for Lighthouse runtime audits (use cicd-pipeline) or general UI styling (use reader-ui-ux).
category: quality
allowed-tools: Read Write Edit Bash Grep Glob
license: MIT
---

# Vite 8 Bundle & Platform Budgets

Guardrails for `apps/web/vite.config.ts`, `.performance-budgets.json`, `bundle-baseline.json`, and `scripts/check-bundle-budget.mjs`.

## When to Use

- Adding dependencies or lazy chunks in `apps/web` that affect main JS, CSS, lazy chunk, or route budgets.
- Investigating `check-bundle-budget.mjs` failures or Cloudflare Pages >25 MiB asset upload rejections.
- Regenerating `bundle-baseline.json` after intentional architectural chunk changes.

## Hard Invariants (`AGENTS.md` Tier 1 & `scripts/AGENTS.md`)

1. **25 MiB Cloudflare Pages per-file hard cap:**
   Cloudflare Pages rejects ANY single file in `apps/web/dist/` over 25 MiB at upload time — *after* `tsc`, `vite build`, SW generation, and gzip budgets all pass.
   - `injectManifest.globIgnores` (`**/*.wasm`, `**/*.onnx`) excludes files from the SW precache ONLY; it does **not** exclude them from `dist/` upload!
   - `apps/web/vite.config.ts` drops oversize emitted assets (such as `onnxruntime-web`'s 25.6 MiB WASM) in `generateBundle` so Transformers.js fetches version-pinned WASM from ORT's CDN at runtime.
   - `scripts/check-bundle-budget.mjs` enforces `.performance-budgets.json -> platformLimits.cloudflarePagesMaxFileBytes` over *every* file via `walkAllFiles()`.
2. **Never import heavy runtimes statically into the main/reader chunk:**
   Keep `@huggingface/transformers`, ONNX runtimes, EPUB packager, and admin routes behind dynamic `import()` boundaries. Avoid pulling `zod` (~12 KB) into tight reader route chunks where a small local guard suffices.
3. **Static imports over `readFileSync(new URL(...))`:**
   In `vite.config.ts` and Node scripts, use static JSON imports or `path.join(__dirname, 'literal')` so Codacy's `security/detect-non-literal-fs-filename` passes.
4. **Baseline updates must be intentional:**
   Only regenerate `bundle-baseline.json` via `./scripts/generate-bundle-baseline.sh` after verifying no accidental dependency bloat entered the entry chunk.

## Standard Commands

```bash
TURBO_TELEMETRY_DISABLED=1 pnpm build
node scripts/check-bundle-budget.mjs
./scripts/generate-bundle-baseline.sh   # only after intentional chunk change
```

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "Adding `**/*.wasm` to `globIgnores` keeps it off Cloudflare Pages." | `globIgnores` only excludes files from the Workbox SW precache manifest; the file still lives in `dist/` and fails the 25 MiB Pages upload cap. |
| "The gzip budget passed, so deploy will succeed." | Platform limits check *uncompressed* per-file bytes (`walkAllFiles()`), not gzipped JS/CSS sizes. |
| "I'll raise `.performance-budgets.json` so CI goes green." | Never weaken a sensor to pass; split the chunk, lazy-load the import, or remove the bloated dependency first. |

## Red Flags

- [ ] Any single emitted or copied file in `apps/web/dist/` exceeding 25 MiB.
- [ ] Static import of `@huggingface/transformers`, `onnxruntime-*`, or admin/author modules in the main bundle.
- [ ] Editing `bundle-baseline.json` by hand instead of running `./scripts/generate-bundle-baseline.sh`.
- [ ] Raising `.performance-budgets.json` ceilings without an ADR explaining the trade-off.
