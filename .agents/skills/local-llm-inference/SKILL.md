---
version: "1.0.0"
name: local-llm-inference
description: >
  Run local @huggingface/transformers and onnxruntime-node inference suites with RAM and Node-realm guards. Not for unit tests (use vitest-react-testing).
category: quality
allowed-tools: Read Write Edit Bash Grep Glob
license: MIT
---

# Local LLM / ONNX Editorial Inference

Repo-tailored guardrails for `packages/reader-core/src/ai/` local inference adapters (`story-logic-editorial.ts`, `story-logic-corpus.live.test.ts`, `transformers-editorial.live.test.ts`).

## When to Use

- Running opt-in `SL_LIVE=1` / `E2E_LIVE` / `E2E_DIAG` local model inference suites.
- Modifying `@huggingface/transformers` pipeline loaders, quantization (`q4`/`q8`), or editorial grounding validation.
- Debugging SIGKILL/SIGTERM OOM kills or `Float32Array` realm errors during local model runs.

## Hard Constraints (`AGENTS.md` Tier 1/2 & `agents-docs/LEARNINGS.md`)

1. **Memory precheck & mid-run headroom (Tier 2 #13):**
   - Never run inference suites concurrently with any other Vitest/build process.
   - Check `free -m` shows **>= 2.8 GB available** before starting pipeline init (inflated baseline causes repeatable SIGKILL at ~10–12s).
   - Maintain **>= 1.5 GB instantaneous available RAM** during generation spikes; prefer one fresh process per corpus item with a per-item memory guard.
2. **Always run Node-native inference with `--environment node`:**
   Under jsdom, `Float32Array` originates from a different realm than `onnxruntime-node`, failing every generation with *"A float32 tensor's data must be type of function Float32Array()"* (misleadingly surfaced as `engine_missing`).
3. **Accepted `transformers.js` devices are `cuda | webgpu | cpu` only:**
   There is no `wasm` device option — passing `wasm` fails pipeline load. Use `cpu` for portable fallback.
4. **Model grounding minimum is 1.5B (`Qwen2.5-1.5B-Instruct`):**
   0.5B models echo schema sketches verbatim and paraphrase quotes instead of citing verbatim, causing `validateEditorialFindings` to reject every finding as `incomplete_analysis`.
5. **Keep `onnxruntime-node` in pnpm's ignored builds (Tier 1):**
   Its Linux/x64 native binding ships inside the tarball; never run `pnpm approve-builds` to execute postinstall scripts.
6. **Opt-in raw output debugging:**
   Pass `onDebugLog` (e.g., `SL_DEBUG=1` in `story-logic-corpus.live.test.ts`) rather than raw `console.*` in library code.

## Standard Live Command

```bash
free -m  # require >= 2800 MiB available
cd packages/reader-core
SL_LIVE=1 SL_DEVICE=cpu pnpm exec vitest run --environment node \
  --testTimeout=900000 src/ai/__tests__/story-logic-corpus.live.test.ts
```

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "Default jsdom Vitest config works for all `reader-core` tests." | jsdom's `Float32Array` realm mismatch breaks `onnxruntime-node` every time; pass `--environment node`. |
| "I checked `free -m` at startup, so multi-item batch runs are safe." | Generation spikes still trigger SIGTERM if instantaneous available RAM drops below ~1.5 GB; isolate one fresh process per item. |
| "Let's approve `onnxruntime-node` build scripts to fix load issues." | `AGENTS.md` Tier 1 forbids approving its postinstall; the prebuilt binding is already shipped in the tarball. |

## Red Flags

- [ ] Running `SL_LIVE=1` without `--environment node` or with `< 2.8 GB` available RAM.
- [ ] Passing `device: 'wasm'` to `@huggingface/transformers`.
- [ ] Running inference suites concurrently with another Vitest or `quality_gate.sh` process.
- [ ] Adding static `@huggingface/transformers` imports to `apps/web` initial bundles.
