# Available Skills

Auto-generated from skill definitions. Run this script to regenerate.

## Coordination

| Skill             | Description                                                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goap-agent`      | Plan, decompose, and coordinate complex multi-step tasks and parallel/swarm phases in plans/. Not for architectural contradictions (use triz).                                                                   |
| `jules-delegator` | Delegate self-contained coding tasks to Jules sessions via the Jules CLI. Not for local multi-step orchestration (use goap-agent).                                                                               |
| `skill-creator`   | Author, optimize, and restructure skills under .agents/skills/ per agentskills.io spec. Not for grading/benchmarking skill outputs (use skill-evaluator).                                                        |
| `triz`            | Identify and resolve architectural contradictions using two-phase TRIZ analysis and 40 inventive principles. Not for multi-step task scheduling (use goap-agent) or routine bug fixes without design trade-offs. |

## General

| Skill        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `impeccable` | Use when the user wants to design, redesign, shape, critique, audit, polish, simplify, harden, animate, or otherwise improve a frontend interface: websites, landing pages, dashboards, product UI, components, forms, settings, onboarding, empty states, and native iOS or Android screens. Handles UX review, hierarchy, layout, typography, color, motion, UX copy, accessibility, responsive behavior, edge cases, and capturing or documenting design systems (DESIGN.md, tokens). Also for making bland UI bolder, loud UI quieter, or ambitious visual effects. Not for backend-only or non-UI tasks. |

## Knowledge-Management

| Skill            | Description                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `learn`          | Extract non-obvious session learnings into AGENTS.md/LEARNINGS.md in the same PR (Tier 2 #12). Not for retrieving past notes (use memory-context). |
| `memory-context` | Retrieve past learnings and analysis via csm CLI (or grep fallback in fresh clones). Not for recording new learnings (use learn).                  |

## Quality

| Skill                    | Description                                                                                                                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accessibility-auditor`  | Audit web UI for WCAG 2.2 AA compliance, screen readers, keyboard navigation, and contrast. Not for EPUB 3 package a11y metadata (use epub-accessibility).                                                                                |
| `agents-md`              | Create and maintain AGENTS.md rules and thin model adapters under the 200-LOC cap. Not for authoring individual skills (use skill-creator).                                                                                               |
| `codacy`                 | Query, triage, and fix required Codacy PR analysis findings and local scans. Not for holistic manual PR review (use code-review-assistant).                                                                                               |
| `code-quality`           | Review and refactor inline code smells, DRY violations, and complexity in active files. Not for PR-wide merge review (use pr-review-fix).                                                                                                 |
| `code-review-assistant`  | Perform holistic PR review for risk, cross-file consistency, and change impact. Not for automated lint/fix pipelines (use pr-review-fix).                                                                                                 |
| `dogfood`                | Run exploratory QA on a live web app to find UX/functional bugs with video/screenshot repros. Not for deterministic CI specs (use playwright-e2e).                                                                                        |
| `epub-accessibility`     | Use for EPUB Accessibility 1.1 vs 1.2 checks, metadata claims, accessibility evidence wording, and accessible reading UI decisions. Not for WCAG app-UI audits (see accessibility-auditor) or conformance evidence (see epub-validation). |
| `epub-reader-regression` | Use for EPUB corpus triage, cross-browser reader tests, CFI/pagination, RTL, fixed-layout, and media overlay regressions. Not for implementing loader/TOC anchoring (see epub-rendering-and-cfi).                                         |
| `epub-security-ingest`   | Use for hostile ZIP/XML/SMIL ingestion, archive limits, sanitization, origin isolation, and adversarial fixtures. Not for packaging (epub-authoring-export) or conformance reports (epub-validation).                                     |
| `epub-validation`        | Integrate EPUBCheck, normalize findings/source locations, and produce conformance reports. Not for hostile-archive safety (use epub-security-ingest).                                                                                     |
| `local-llm-inference`    | Run local @huggingface/transformers and onnxruntime-node inference suites with RAM and Node-realm guards. Not for unit tests (use vitest-react-testing).                                                                                  |
| `offline-data-integrity` | Use for IndexedDB schema migrations, transactional downloads, sync idempotency, quota behavior, and recoverability. Not for service-worker caching mechanics (see pwa-offline-sync).                                                      |
| `playwright-e2e`         | Author and debug Playwright E2E, cross-browser WebKit/Firefox, PWA offline, axe WCAG, and Ladybird smoke specs. Not for Vitest unit/component tests (use vitest-react-testing) or manual exploratory QA (use dogfood).                    |
| `privacy-first`          | Prevent personal emails and PII from entering code, fixtures, or docs. Not for general vulnerability audits (use security-code-auditor).                                                                                                  |
| `safe-regex-authoring`   | Prevent ReDoS in TS/JS regexes using matchBounded/testBounded (ADR-034) and bounded quantifiers. Not for full security audits (use security-code-auditor).                                                                                |
| `security-code-auditor`  | Perform read-only security audits of auth, EPUB parsing, signed URLs, and offline sync. Not for implementing auth features (use secure-invite-and-access).                                                                                |
| `shell-script-quality`   | Write safe, portable bash/sh scripts with ShellCheck fixes and BATS tests. Not for GitHub Actions YAML authoring (use cicd-pipeline).                                                                                                     |
| `skill-evaluator`        | Grade, benchmark, and validate skill evals/evals.json quality. Not for authoring or restructuring SKILL.md files (use skill-creator).                                                                                                     |
| `testdata-builders`      | Maintain deterministic testkit builders and fixtures when schema entities change. Not for Vitest/RTL debugging (use vitest-react-testing).                                                                                                |
| `testing-strategy`       | Plan test pyramids, coverage goals, and Vitest/Playwright strategy across features. Not for React act()/mock debugging (use vitest-react-testing).                                                                                        |
| `vite-bundle-budgets`    | Manage Vite 8/Rolldown chunking, .performance-budgets.json limits, bundle-baseline.json, and the 25 MiB Cloudflare Pages per-file cap. Not for Lighthouse runtime audits (use cicd-pipeline) or general UI styling (use reader-ui-ux).    |
| `vitest-react-testing`   | Write and debug Vitest + React 19 Testing Library suites in this repo. Handles act() warning guards, vi.hoisted() mocks, fork-pool memory limits, and coverage floors. Not for Playwright browser E2E (use playwright-e2e).               |

## Research

| Skill                 | Description                                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `do-web-doc-resolver` | Resolve URLs and technical queries into compact LLM-ready markdown via Python cascade. Not for interactive browser actions (use agent-browser). |

## Workflow

| Skill                        | Description                                                                                                                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-browser`              | Automate real browser sessions via agent-browser CLI (navigate, click, fill, screenshot, extract). Not for automated Playwright CI specs (use playwright-e2e).                                                                          |
| `cicd-pipeline`              | Design and harden GitHub Actions, Lighthouse budgets, and CI/CD workflows. Not for Cloudflare resource bindings (use cloudflare-deployment).                                                                                            |
| `cloudflare-deployment`      | Troubleshoot Cloudflare Pages/Worker deploys, D1/R2/KV bindings, error 10042, and preflight checks. Not for Worker route code (use cloudflare-worker-api).                                                                              |
| `cloudflare-worker-api`      | Structure Hono Worker routes, Zod validation, observability order, and typed envelopes. Not for auth/session rules (use secure-invite-and-access).                                                                                      |
| `epub-authoring-export`      | Use for EPUB 3 manuscript authoring, OPF/manifest/spine/nav generation, metadata, and deterministic ZIP packaging (mimetype ordering). Not for hostile uploads (see epub-security-ingest) or validation evidence (see epub-validation). |
| `epub-rendering-and-cfi`     | Implement resilient EPUB rendering, TOC, and multi-signal CFI/text/chapter anchoring (ADR-006). Not for hostile uploads (use epub-security-ingest).                                                                                     |
| `github-actions-version-fix` | Fix GitHub Actions unresolved action errors by finding exact version tags and 40-char SHAs via gh CLI. Not for full PR lifecycle (use github-pr-workflow).                                                                              |
| `github-pr-workflow`         | Manage branch creation, PR lifecycle, CI diagnosis, conflict rebasing, and manual squash merges via gh CLI. Not for deep code/security review auto-fixes (use pr-review-fix) or cutting releases (use release-management).              |
| `harness`                    | Map do-harness feedforward guides, feedback sensors, and self-correction when a sensor fires. Not for general CI authoring (use cicd-pipeline).                                                                                         |
| `migration-refactoring`      | Execute dependency upgrades, framework migrations, and lockfile conflict recovery safely. Not for small local refactors (use code-quality).                                                                                             |
| `pr-review-fix`              | Run end-to-end PR review, static/security checks, and auto-fix must-fix findings on a PR. Not for routine branch/merge orchestration (use github-pr-workflow).                                                                          |
| `pwa-offline-sync`           | Design service-worker caching, Cache Storage, and offline sync queues per ADR-005. Not for IndexedDB schema migrations (use offline-data-integrity).                                                                                    |
| `reader-ui-ux`               | Build localized (13 locales), accessible reader/admin UI with OKLCH tokens, View Transitions, and mutual-exclusivity panels. Not for WCAG audits (use accessibility-auditor).                                                           |
| `release-management`         | Cut releases, bump versions, sync changelog, and publish tags via release scripts. Not for routine feature PRs (use github-pr-workflow).                                                                                                |
| `secure-invite-and-access`   | Implement grants, Argon2id hashing, session revocation, and signed R2 URLs per ADR-004. Not for general Worker routing (use cloudflare-worker-api).                                                                                     |
| `turso-schema-migrations`    | Design D1/Turso SQLite schemas, idempotent migrations, and atomic challenge updates. Not for Worker HTTP route handlers (use cloudflare-worker-api).                                                                                    |

---

_Generated by ./scripts/generate-available-skills.py_
