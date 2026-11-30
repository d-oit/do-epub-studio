---
version: "2.0.0"
name: triz
description: >
  Identify and resolve architectural contradictions using two-phase TRIZ analysis and 40 inventive principles.
  Not for multi-step task scheduling (use goap-agent) or routine bug fixes without design trade-offs.
category: coordination
allowed-tools: Read Write Edit Grep Glob
license: MIT
---

# TRIZ — Contradiction Analysis & Inventive Resolution

Two-phase structured engineering methodology for resolving architectural trade-offs in `d.o.EPUB Studio` (offline sync vs security, EPUB rendering fidelity vs XSS isolation, bundle budgets vs feature richness).

## When to Use

- Architectural decisions with competing constraints (improving parameter A degrades parameter B).
- Designing new ADRs under `plans/` where naive compromise weakens security, offline integrity, or performance.
- Breaking deadlocks on permissions, caching, EPUB sanitization, or state management.

## Phase 1 — Contradiction Analysis (Always Run First)

1. **Define the Ideal Final Result (IFR):** State what the system achieves with zero added complexity, zero security regression, and zero user friction.
2. **Inventory Available Resources:** Existing Cloudflare Workers/D1/R2/KV bindings, IndexedDB, Cache Storage, Web Workers, sandboxed iframes, and Zod schemas.
3. **Classify the Contradiction:**
   - **Technical Contradiction:** Improving X worsens Y (e.g., richer EPUB interactivity worsens XSS attack surface).
   - **Physical Contradiction:** Element E must have property P *and* not-P (e.g., offline book bytes must be cached locally yet unreadable after revocation).
4. **Output a Contradiction Statement:** Record improving parameter, worsening parameter, root constraint, and IFR before proposing solutions.

## Phase 2 — Inventive Resolution

Apply separation principles (for physical contradictions) and the highest-leverage TRIZ inventive principles (for technical contradictions):

| Separation / Principle | d.o.EPUB Studio Application |
|------------------------|-----------------------------|
| **Separation in Space** (#1 Segmentation, #2 Taking Out) | Isolate untrusted EPUB HTML in scriptless sandboxed iframes while running UI controls in the parent React shell. |
| **Separation in Time** (#10 Prior Action, #15 Dynamics) | Encrypt offline book payloads at download time and destroy the wrapping key immediately on auth loss. |
| **Separation on Condition** (#3 Local Quality, #24 Intermediary) | Serve R2 EPUB bytes exclusively via short-lived Worker-signed URLs rather than exposing raw bucket URLs. |
| **Multi-Signal Redundancy** (#11 Beforehand Cushioning) | Anchor annotations with CFI + text quote + chapter fallback (ADR-006) so pagination shifts never orphan highlights. |
| **Feedback & Self-Service** (#23 Feedback, #25 Self-Service) | Use idempotent mutation IDs and revision checks so offline sync self-heals on reconnect (ADR-005). |

### Resolution Template (for ADRs in `plans/`)

```markdown
## Contradiction
- **Improving:** <parameter A>
- **Worsening:** <parameter B>
- **IFR:** <ideal outcome without compromise>

## TRIZ Principle Applied
- **Principle:** <#N Name — Separation axis>
- **Design:** <concrete architecture eliminating the trade-off>
- **Trade-offs Accepted:** <explicit residual limits>
```

## Integration

- Pair with `goap-agent` once the architecture is chosen to decompose and execute implementation phases.
- Record every resolved architectural decision as an ADR in `plans/<NNN>-adr-*.md` and index it in `plans/ADR-INDEX.md`.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "I already know a workaround — skip Phase 1 analysis." | Skipping Phase 1 locks in compromise designs; formulating the IFR and exact physical/technical contradiction exposes cleaner separations. |
| "We just have to accept weaker security for better UX." | TRIZ rejects trade-off acceptance until separation in space, time, condition, and scale have been exhausted. |
| "Writing the contradiction down is overhead." | Capturing the contradiction and principle in `plans/<NNN>-adr-*.md` prevents future agents from re-introducing the trade-off. |

## Red Flags

- [ ] Proposing a solution before writing the explicit improving/worsening contradiction and IFR.
- [ ] Accepting a security regression (e.g., adding `allow-scripts` or exposing raw R2 URLs) as an "unavoidable trade-off."
- [ ] Jumping straight into multi-file edits without recording an ADR for an architectural decision.
