# GOAP-1435: Close out AI-03 — live corpus re-run and human creator style acceptance

**Status:** Complete (all phases [x]; AI-03 accepted; GOAP-999 closed — see Execution notes)
**Type:** GOAP sprint (last open slice of GOAP-999)
**Related:** ADR-999 §3 corpus items 1–8 (`plans/999-adr-reader-creator-editorial-contract.md`), GOAP-999 audit AI-03 row (`plans/999-goap-codebase-improvements-uiux-e2e-audit.md`), GOAP-273 engine adapters + corpus (`plans/273-goap-wave4-local-editorial-engines.md`), GOAP-293 app-level dispatch (F1, DONE), #1643 gated cloud dispatch, `packages/reader-core/src/ai/qualification.ts`

## Goal

Close the only open thread in the plans folder: AI-03 is PARTIAL with "human creator
style review outstanding" after the engine adapters, app-level dispatch, and gated
cloud dispatch all landed. A fresh live corpus run plus a structured human style
review either converts AI-03 to DONE (and GOAP-999 to COMPLETE) or produces concrete,
actionable style objections — nothing else in the repository is changed.

**Out of scope:** cloud provider qualification (`POST /assistance/dispatch` stays
deliberately 501 `ASSISTANCE_NOT_CONFIGURED` until a provider is user-selected and
qualified); model retuning except where a re-run surfaces a defect in the shipped
engine; any feature work. If the review surfaces defects, they become follow-up
plans — this sprint records evidence and decisions only.

## Preconditions

- `free -m` shows ≥ ~2.8 GB available before inference-heavy runs (AGENTS.md Tier 2 #13).
- Serialize vitest runs; never run two suites concurrently (worker-fork crashes).
- Work on a feature branch; never commit to `main` directly.
- The corpus lanes are opt-in and download models: `SL_LIVE=1` / `E2E_LIVE=1` only,
  never in default CI runs.

## Strategy

Sequential — every phase consumes the previous phase's output, and Phase 3 is a human
gate. No parallel agents: this is a single-area evidence/review sprint with one
documentation deliverable.

| Phase | Scope                                                                                                                                                                                                                                                                                                                                                                         | Status | Gate                                                                                                                                                                                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Fresh live corpus evidence at adapter level: LanguageTool lane (ADR-999 §3 items 1/2/4/6/7/8) + story-logic live lane (items 3/5/6) against the shipped `onnx-community/Qwen2.5-0.5B-Instruct` (q8, sampling, 300 s bound); record item-6 measurement and residual timeouts honestly (B2 accepted 5/7 + timeouts — do not revert the model)                                   | [x]    | `SL_LIVE=1 pnpm --filter @do-epub-studio/reader-core exec vitest run src/ai/__tests__/story-logic-corpus.live.test.ts` and the LanguageTool live lane per `qualification.ts` evidence; exit 0; raw evidence captured to session scratchpad, not the repo      |
| 2     | Human style-review packet: for each of the four categories (spelling, grammar, story, logic) pick representative real-book passages from Phase 1 outputs; each entry shows passage context, emitted findings, citations/provenance (`spans[]`, quote, source SHA-256), and uncertainty marking; packet lives in the session scratchpad (contains book text — never committed) | [x]    | Packet covers all four categories and all eight §3 properties' observable outputs; every finding carries provenance fields; no book text in `git status`                                                                                                      |
| 3     | Human gate — creator style acceptance: the user reviews the packet and either (a) accepts style quality → AI-03 evidence is complete, or (b) rejects with specific objections → AI-03 stays PARTIAL, objections are recorded verbatim, no automatic model or prompt changes                                                                                                   | [x]    | Explicit user decision recorded in this file's Execution notes; "accepted" means editorial agreement only (ADR-999 contract)                                                                                                                                  |
| 4     | Status reconciliation + delivery: GOAP-999 AI-03 row → DONE (or objections recorded), header Status → COMPLETE, §7 index disposition updated; learnings via `learn` skill in the same PR; atomic commit + PR                                                                                                                                                                  | [x]    | `SKIP_DESIGN=1 ./scripts/quality_gate.sh`; harness strict verification `--since origin/main`; docs sensors pass (`node scripts/check-adr-index.mjs`, `node scripts/check-plan-references.mjs`); commit subject ≤72 chars via `./scripts/atomic-commit/run.sh` |

## Execution notes

- **Outcome:** all phases complete — GOAP-999's final open slice (AI-03) closed. Live
  evidence: LanguageTool 6/6 §3 corpus properties (re-pinned 6.9-SNAPSHOT digest
  `88ea06e0…`, consciously re-pinned per ADR-274 D3 after upstream snapshot drift);
  shipped 0.5B/q8 story/logic engine produced grounded, question-only findings with
  verbatim citations. Human creator style gate: **accepted** in-session. Known honest
  limitation: the 0.5B engine is deadline-marginal on CPU hosts (suite draws of
  items 3/5/6 intermittently hit the 300 s product deadline; all completions were
  grounded and contract-clean).
- No literal dates in this file or its edits at execution time; timestamps come from
  tooling (`new Date().toISOString()`), status lines state facts without dates.
- The review packet is derived from user book content: keep it in the session
  scratchpad or an untracked temp directory; it must never enter git, and no R2/file
  URL is ever exposed — passages are read through the creator's own signed-URL read
  path only if app-level extraction is needed (prefer adapter-level corpus text).
- Engine facts pinned by GOAP-273 B2 stand: shipped model is the 0.5B q8 build; the
  older 1.5B/q4 corpus runs are superseded evidence and must not be used to justify a
  model revert.
- If Phase 1 cannot run (model download failure, OOM, engine container unavailable),
  capture the exact error and stop — AI-03 stays PARTIAL; do not fabricate corpus
  evidence and do not substitute fixtures for real-engine runs.
- Learnings: record non-obvious findings (e.g. lane invocation quirks, RAM headroom)
  in the same PR per `agents-docs/LEARNINGS.md` scoping; explicit "none" if nothing
  non-obvious emerged.

## Alternatives considered

- **Skip the re-run and accept the recorded 2026-09/10 evidence.** Rejected: the
  shipped engine changed after the older corpus runs (1.5B/q4 → 0.5B/q8), and a human
  style review against stale outputs would accept evidence for a model that no longer
  ships. Fresh runs are cheap relative to a wrong acceptance.
- **Bundle cloud provider qualification into this sprint.** Rejected: it needs a user
  provider choice and server-side secrets, and #1643 deliberately keeps dispatch
  unqualified (501). Qualification is its own plan with its own security review.
- **Treat the style review as automatable (LLM-as-judge).** Rejected: the plan's whole
  point is a human creator accepting style; an automated judge would recreate the
  same "automated corpus passes, human review outstanding" state.
