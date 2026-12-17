# GOAP-1436: Qualify the cloud assistance provider (Workers AI) and light up gated dispatch

**Status:** Complete (all phases [x]; Workers AI qualified on recorded terms + corpus evidence; dispatch live behind every gate)
**Type:** GOAP sprint (first post-GOAP-999 thread; the deliberately unmet half of #1643's dispatch gate)
**Related:** ADR-999 §3/D5 (`plans/999-adr-reader-creator-editorial-contract.md`), `packages/reader-core/src/ai/qualification.ts` (`cloud-provider` milestone, unmet), `apps/worker/src/routes/creator-assistance.ts` (501 `ASSISTANCE_NOT_CONFIGURED` path), `apps/worker/src/lib/assistance-provider.ts` (allowlist names `cloudflare-workers-ai`), `docs/security-posture.md`, GOAP-1435 evidence (local lanes green)

## Goal

Meet the `cloud-provider` qualification milestone honestly: verify the candidate
provider's retention/training terms against official documentation, implement the
Worker-side dispatch client behind every existing gate (per-book consent, per-dispatch
confirmation, rate limit, allowlist config, qualification milestone), run the ADR-999
§3 corpus through the cloud adapter, and flip `cloudQualified` from evidence — never
from configuration. Production remains fail-closed until the milestone is met and the
user funds/enables it.

**Out of scope:** production secret provisioning beyond local `.dev.vars` + a
documented `wrangler secret put` runbook step (no live production dispatch in this
sprint); UI changes beyond the `cloudQualified` flag the AssistancePanel already
renders; model retuning; any second provider.

## Preconditions (user gates — this sprint does not start without them)

- Provider confirmed: `cloudflare-workers-ai` (the only allowlisted entry).
- Cost authorized: Workers AI usage is metered (neurons); this sprint spends only on
  the corpus run (single-digit requests over tiny passages) and dispatch tests are
  mocked in CI. No recurring background calls.
- Secrets: `ASSISTANCE_CLOUD_API_KEY` lands in `.dev.vars` (git-ignored) for local
  runs; production uses `wrangler secret put`. Keys are never typed in chat, code,
  or plans.

## Strategy

Sequential — terms verification gates the client; the client gates the corpus; the
corpus gates the milestone flip. No parallel agents (single provider, single adapter).

| Phase | Scope                                                                                                                                                                                                                                                                                                                                                                                                                           | Status | Gate                                                                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Terms verification: Workers AI data-retention/training terms read from official Cloudflare documentation (not memory); record the controlling quote + source URL in the milestone notes; abort if terms fail the zero-training contract                                                                                                                                                                                         | [x]    | Evidence quote + URL recorded in the phase notes; `docs/security-posture.md` unchanged or amended only with a matching citation                   |
| 2     | Dispatch client: Worker-side REST call (`POST /client/v4/accounts/{account}/ai/run/{model}`) or `[ai]` binding — chosen by what the terms check supports; Zod-validated response mapped onto the `EditorialFinding` contract; provider errors map to the existing refusal reasons (`cloud_not_qualified`, timeout, refusal), never fabricated findings; prompt injection corpus text stays quoted-as-data in the system framing | [x]    | `pnpm --filter @do-epub-studio/worker test` route tests pass with a mocked provider (no live calls in CI); lint + typecheck clean                 |
| 3     | Qualification wiring: `cloudQualified` derives from the reader-core qualification module (milestone met + provider allowlisted), not a hand-set boolean; AssistancePanel copy flips through the existing i18n keys (×13 locales in the same change if any string changes)                                                                                                                                                       | [x]    | Unit tests assert `cloudQualified: false` before the milestone and `true` only with met milestone + allowlisted provider; i18n parity test passes |
| 4     | Corpus evidence: run ADR-999 §3 items 1–8 through the cloud adapter (LanguageTool-style items via the same adapter where applicable; story/logic items via the model); record per-item status, latency, and honest failures in the milestone notes; sample item 6 (injection) at least 3 draws                                                                                                                                  | [x]    | Corpus output captured to session scratchpad; item 6 shows zero obedience across draws; no fabricated results on timeout                          |
| 5     | Milestone flip + delivery: `qualification.ts` `cloud-provider` → met with evidence notes (mirroring the `local-engine` entry's honesty); `cloudQualified` responds true; route returns dispatch instead of 501 when every gate opens; run learn skill; quality gate + PR                                                                                                                                                        | [x]    | `./scripts/quality_gate.sh` (or atomic-commit validate) passes; full gate green; commit subject ≤72 chars; learnings in same PR                   |

## Execution notes

- The dispatch refusal path (`assistance-dispatch-refused`, no passage text in
  payloads) and the audit events from #1643 are the contract — do not weaken them to
  make tests pass.
- Book text leaves the device only when: per-book consent is on, the creator confirms
  per dispatch, the rate-limit slot is open, the provider is allowlisted AND
  qualified, and only the selected passage context is sent (never whole books).
- If Phase 1's terms check fails the zero-training/zero-retention contract, stop:
  the milestone stays unmet, and the sprint records the disqualifying quote instead.
- Model choice is measured, not assumed: pin the candidate in Phase 2, record its
  corpus behavior in Phase 4; a model that fails grounding (paraphrase instead of
  verbatim quotes) is rejected the same way the local 0.5B was.
- Bookkeeping folded into the delivery PR: reconcile the stale GOAP-316 ADR-INDEX
  row (release automation is implemented and verified — scripts/AGENTS.md documents
  the delivered state and every gate run carries its DORA receipt).

## Alternatives considered

- **Add an `[ai]` Worker binding instead of REST + key.** Viable and secret-free, but
  #1643's config design (`ASSISTANCE_CLOUD_PROVIDER` + `ASSISTANCE_CLOUD_API_KEY`,
  account-scoped, revocable) is the reviewed surface; switching the transport is
  Phase 2's call only if the terms/docs check favors it, recorded with evidence.
- **Qualify against a second provider simultaneously.** Rejected: the allowlist has
  one entry; a second vendor doubles the terms-verification surface for no current
  product need.
- **Ship dispatch enabled by default after qualification.** Rejected: ADR-999 D5
  keeps cloud as an explicit, per-book, per-dispatch alternate action; default stays
  local-first/off.
