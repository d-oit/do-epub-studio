# GOAP-1434: In-reader footnote popovers and creator glossary lookup

**Status:** In Progress
**Date:** 2026-12-11
**Issue:** #1545
**Related:** ADR-082a (panel mutual exclusivity), ADR-006 (multi-signal locators), ADR-035/ADR-278 (sanitizer allowlist ratchet), ADR-063a (OKLCH tokens), #1491, GOAP-1023 Wave 3 (FEAT-04)

## Goal

Let readers open sanitized footnote content in a popover without losing their reading position, and inspect creator-approved glossary terms in-reader — with the reader iframe sandbox remaining strictly script-free (`allow-scripts` absent) and all UI meeting WCAG 2.2 AA keyboard/focus requirements.

## Baseline findings (2026-12-11, main @ 06ff15bf)

- Chapters render one sandboxed iframe per spine item with `sandbox: ['allow-same-origin']` only (`apps/web/src/features/reader/hooks/useEpubRendition.ts:162`, `packages/reader-core/src/epub-loader.ts:201`); frames are same-origin, so the parent can attach listeners to `contents.document`, but nothing executes in-frame.
- Only `resource#epubcfi(...)` link fragments are intercepted today (`useEpubRendition.ts:41-118`); same-document `#frag` and cross-chapter footnote links fall through to default browser behavior.
- The sanitizer strips namespaced `epub:type` (not in `EPUB_ADD_ATTR`; DOMPurify defaults lack it), and ADR-278 makes the allowlist shrink-only — so `epub:type` cannot be passed through. Detection must use `role="doc-noteref"` / `role="doc-footnote|doc-endnote|doc-rearnote"` (role/aria-* survive) plus structural heuristics (`aside` survives).
- Glossary terms live in `book_references` (`packages/schema/migrations/0014-references-style.sql:10-28`), `kind='glossary_term'`; creator-approved = `verified = 1`. No reader-facing glossary endpoint exists.
- The capability matrix has no footnote row; the glossary row is "Partial — lookup not asserted" (`docs/epub-capability-matrix.md:54`).

## Progress Summary

| Phase | Scope                                                                                                                                                          | Status | Gate                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------- |
| 1a    | `packages/reader-core/src/footnotes.ts`: noteref detection + footnote extraction + fragment sanitizer, exported from `index.ts`; unit tests incl. hostile HTML | [x]    | reader-core profile: typecheck, lint, test-unit |
| 1b    | `GET /api/books/:bookId/glossary` (readerAuth + assertBookAccess, Zod schemas, contract registry + `api-contract.json` regen, auth-negative tests)             | [x]    | worker-api profile                              |
| 2     | Web: glossary API client + offline cache (IDB v7 store), `FootnotePopover` dual-path popover (`popover="auto"` + fallback), selection→glossary match, i18n ×13 | [x]    | pwa-offline + accessibility profiles            |
| 3     | Playwright: keyboard open/Escape, focus restore, CFI unchanged, sandbox attr assertion                                                                         | [ ]    | integration-e2e profile                         |
| 4     | Capability-matrix rows, full `quality_gate.sh`, do-harness strict verification, PR                                                                             | [ ]    | release gate                                    |

## Execution notes

- Footnote popover is transient UI, **not** a `ReaderPanel`: the `ReaderPanel` union (ADR-082a) stays untouched; close the popover on `activePanel` change and on rendition relocate.
- Never call `rendition.display()` for popover content — position preservation comes from not navigating. Cross-chapter footnote targets extract from raw archive text (`book.archive`), sanitized as fragments.
- Footnote HTML is re-sanitized with a fragment-scoped DOMPurify config (`WHOLE_DOCUMENT: false` over body tags) plus the href scheme/host policy before it ever leaves the sandbox boundary.
- Any regex over footnote/noteref input uses `matchBounded`/`testBounded` from `@do-epub-studio/shared` (ADR-034) with a length guard.
- Glossary offline cache follows the `permissions.ts` fetch→IDB→fallback triad; new IDB store requires `OFFLINE_DB_VERSION` bump with an upgrade block.
- `epub:type`-only books without role attributes or `aside` targets keep default browser fragment navigation (no popover); recorded as a capability-matrix caveat, not a sanitizer change.
