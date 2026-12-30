# 320 — GOAP: Open issues implementation (12 issues, ordered by priority + dependency)

## Goal

Implement all 11 actionable open GitHub issues in dependency order. Issue #1650 (P1
a11y screen-reader journey) is externally blocked — requires a manual NVDA/VoiceOver
session and cannot be automated. Each issue gets its own branch + PR.

## Issue inventory (2026-12-25 audit)

| #    | Pri | Type | Title                                                   | Key files                                              |
| ---- | --- | ---- | ------------------------------------------------------- | ------------------------------------------------------ |
| 1650 | P1  | a11y | Screen-reader journey through reflowable EPUB           | **EXTERNALLY BLOCKED** — manual NVDA/VoiceOver         |
| 1701 | P2  | bug  | EPUB: Remap imported internal chapter links             | `epub-to-draft.ts`, `packager.ts`, `serializer.ts`     |
| 1704 | P2  | bug  | Insights: Calculate streaks from full reading history   | `apps/worker/src/routes/reader/insights.ts`            |
| 1706 | P2  | enh  | Performance: Conditional EPUB package downloads         | `apps/worker/src/routes/files.ts`, `useOfflineBook.ts` |
| 1694 | P2  | enh  | Reader: Search annotations by text and color            | `CommentsPanel.tsx`                                    |
| 1697 | P2  | enh  | Manuscript formatting on current selection              | `ChapterEditor.tsx`, `AuthorWorkspacePage.tsx`         |
| 1710 | P2  | enh  | Reader: Fix authorization for chapter prefetch          | `prefetch-manager.ts`, `useEpubNavigation.ts`          |
| 1708 | P2  | enh  | Search: Make revision indexing bounded and safe         | `book-search-index.ts`, `epub-revisions.ts`            |
| 1691 | P2  | enh  | Library: Add search and downloaded-only filtering       | `MyLibraryPage.tsx`, `books.ts`, `queries.ts`          |
| 1703 | P2  | enh  | EPUB: Export selected editorial feedback                | `author-publish.ts`, `annotation-export.ts`            |
| 1705 | P2  | enh  | Feedback: Add bulk triage and complete filtered exports | `FeedbackWorkspacePage.tsx`, `feedback.ts`             |
| 1692 | P2  | enh  | Library: Add reader-managed collections and shelves     | schema + worker + UI + IndexedDB (largest)             |

## Dependency graph

```
#1701 (EPUB link remap) ──────────→ #1703 (export editorial feedback)
                                         │
#1704 (insights streaks) ── independent  │
#1706 (conditional downloads) ── indep   │
#1694 (annotation search) ────── indep   │
#1697 (selection formatting) ─── indep   │
#1710 (prefetch auth) ────────── indep   │
#1708 (bounded indexing) ─────── indep   │
#1691 (library search) ─────────→ #1692 (collections, optional soft dep)
#1705 (feedback bulk triage) ───→ shares feedback domain with #1703
#1650 (P1 a11y) ──────────────── EXTERNALLY BLOCKED
```

## Execution strategy: Hybrid (sequential phases, parallel within phase)

### Phase 0 — Externally blocked (document, do not implement)

- **#1650**: Requires manual NVDA/VoiceOver screen-reader session with synthetic
  reflowable fixture. Cannot be automated. Document as blocked with evidence.

### Phase 1 — P2 bug fixes (foundation, sequential)

Quality gate: targeted Vitest + typecheck + lint on touched packages.

1. **#1701 — EPUB: Remap imported internal chapter links**
   - Branch: `fix/1701-epub-import-link-remap`
   - Files: `packages/reader-core/src/epub-to-draft.ts` (396L),
     `packages/reader-core/src/packager/packager.ts` (434L),
     `packages/reader-core/src/packager/serializer.ts` (106L)
   - Problem: Cross-document links (`intro.xhtml#note`) survive import but packaging
     generates chapter paths from draft IDs under `OEBPS/chapters/`, breaking navigation.
   - Fix: Retain source spine-path + fragment identity through conversion; serialize
     internal refs to actual generated destinations; handle reorder, duplicate fragments,
     unresolved targets with diagnostics.
   - Acceptance: 0 broken fixture links, 0 EPUBCheck ERROR/FATAL, security guarantees
     retained (path traversal, hostile URL rejection).

2. **#1704 — Insights: Calculate streaks from full reading history**
   - Branch: `fix/1704-insights-full-history-streaks`
   - Files: `apps/worker/src/routes/reader/insights.ts` (179L),
     `apps/web/src/features/reader/components/info/InsightsSection.tsx`
   - Problem: `LIMIT 30` on sessions query silently undercounts streaks >30 sessions.
   - Fix: Bounded incremental aggregation or indexed queries; NOT unbounded SELECT.
     Timezone-aware day/week/month/year boundaries. Idempotent offline merge.
   - Acceptance: >30-day contiguous streaks correct after sync; leap-year covered;
     no raw reading text in logs; 13-locale strings for new labels.

### Phase 2 — Independent enhancements (parallelizable, sequential in practice)

Quality gate: targeted Vitest + typecheck + lint per issue.

3. **#1706 — Performance: Conditional EPUB package downloads**
   - Branch: `feat/1706-conditional-epub-downloads`
   - Files: `apps/worker/src/routes/files.ts` (73L),
     `apps/web/src/features/library/hooks/useOfflineBook.ts` (142L)
   - Fix: Evaluate `If-None-Match` against R2 object ETag; return 304 for matching
     validators. Auth checks BEFORE validation (no 304 as auth oracle). Standards-
     consistent weak/strong/wildcard handling.

4. **#1694 — Reader: Search annotations by text and color**
   - Branch: `feat/1694-annotation-search-filter`
   - Files: `apps/web/src/features/reader/components/annotations/CommentsPanel.tsx` (442L)
   - Fix: Composable full-text/color/status filtering. No stored markup as HTML.
     Pending/offline entries remain visible. Bounded/virtualized rendering.
     500-line budget via extracted hooks. 13-locale strings.

5. **#1697 — Manuscript formatting on current selection**
   - Branch: `feat/1697-selection-aware-formatting`
   - Files: `apps/web/src/features/author/components/ChapterEditor.tsx` (213L),
     `apps/web/src/features/author/AuthorWorkspacePage.tsx` (440L)
   - Fix: Selection-aware semantic transformations (not placeholder append).
     Reversible toggle (not marker nesting). Undo/redo recovers content + selection.
     Existing sanitizer retained. 13-locale strings.

6. **#1710 — Reader: Fix authorization for chapter prefetch requests**
   - Branch: `fix/1710-prefetch-book-scoped-resolver`
   - Files: `apps/web/src/lib/prefetch-manager.ts` (267L),
     `apps/web/src/features/reader/hooks/useEpubNavigation.ts` (262L)
   - Fix: Pass book-scoped resolver/resource identity to prefetch manager. Use same
     authorized URL/blob semantics as chapter navigation. No R2 URL exposure.
     Blob/URL lifetime cleanup tested.

7. **#1708 — Search: Make revision indexing bounded and safe**
   - Branch: `fix/1708-bounded-search-indexing`
   - Files: `apps/worker/src/lib/book-search-index.ts` (50L),
     `apps/worker/src/lib/epub-revisions.ts` (102L)
   - Fix: Revision-scoped bounded chunked indexing with atomic visible generation.
     State machine: indexing/stale/failed/complete. Idempotent retry/backoff.
     Late workers from old revisions cannot overwrite newer index rows.

### Phase 3 — Dependent / larger features (sequential)

Quality gate: full `./scripts/quality_gate.sh` per issue.

8. **#1691 — Library: Add search and downloaded-only filtering**
   - Branch: `feat/1691-library-search-downloaded-filter`
   - Files: `apps/web/src/features/library/MyLibraryPage.tsx` (241L),
     `apps/worker/src/routes/books.ts` (223L),
     `packages/schema/src/schemas/queries.ts` (162L)
   - Fix: Server-driven title/author search across all authorized pages (not just
     50 in memory). Downloaded-only shelf from verified local package state.
     Stable cursor pagination. Offline-capable. Revocation-safe. 13-locale strings.

9. **#1703 — EPUB: Export selected editorial feedback** (depends on #1701)
   - Branch: `feat/1703-export-selected-editorial-feedback`
   - Files: `apps/worker/src/routes/author-publish.ts` (228L),
     `packages/reader-core/src/packager/annotation-export.ts` (229L)
   - Fix: Opt-in selection of eligible accepted editorial feedback at publication.
     Valid bounded Web Annotation set with quote/CFI/chapter locators + provenance.
     Default publication remains annotation-free. Export-time permission checks.
     0 EPUBCheck ERROR/FATAL.

10. **#1705 — Feedback: Add bulk triage and complete filtered exports**
    - Branch: `feat/1705-feedback-bulk-triage-export`
    - Files: `apps/web/src/features/creator/FeedbackWorkspacePage.tsx` (336L),
      `apps/worker/src/routes/feedback.ts` (368L)
    - Fix: Server-driven composable filters (book/kind/status/resolution/applied)
      with stable cursor pagination across ALL matching threads. Bulk disposition
      with per-item outcomes. Resumable complete exports. 13-locale strings.

11. **#1692 — Library: Add reader-managed collections and shelves** (largest)
    - Branch: `feat/1692-reader-managed-collections`
    - Files: schema migration + `packages/schema/src/schemas/` + worker routes +
      `apps/web/src/features/library/` + IndexedDB offline store
    - Fix: Reader-owned collections with offline creation, membership edits,
      deterministic sync, revocation-safe deletion. Idempotent merge/conflict
      behavior. Keyboard/screen-reader operable. RTL/320px. 13-locale strings.

## Quality gates (before every commit, no exceptions)

- Targeted Vitest runs for touched files only, serialized (never concurrent heavy suites).
- `pnpm typecheck`; `turbo run lint` across ALL packages (`--max-warnings 0`).
- `./scripts/quality_gate.sh` before each commit.
- Stage explicit paths only (never `git add -A`).
- Commits via `./scripts/atomic-commit/run.sh`, subject ≤72 chars.
- New UI strings in all 13 locales together (en + 12 non-English).
- 500 LOC max per source file; extract hooks/logic if approaching limit.
- Semantic design tokens (`text-foreground`, `bg-background`, …) for all UI.
- `matchBounded`/`testBounded` for all regexes against untrusted input (ADR-034).

## Verification

- Each issue's acceptance criteria mapped to specific test assertions.
- EPUBCheck 0 ERROR/FATAL for EPUB-touching issues (#1701, #1703).
- No secrets, tokens, or credentials in any commit.
- `learn` skill after each non-trivial change (Tier 2 #12).

## Out of scope

- #1650 (P1 a11y): externally blocked on manual NVDA/VoiceOver session.
- Any issues not in the open-issue list at audit time.
- Refactoring beyond what each issue's acceptance criteria require.
