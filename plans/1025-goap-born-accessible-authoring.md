# GOAP-1025: Born-accessible EPUB 3 authoring (issue #1543)

**Status:** DONE (implemented in this change set)
**Date:** 2026-12-01
**Issues:** #1543
**Related:** ADR-1017, ADR-1020, `.agents/skills/epub-accessibility/SKILL.md`, `.agents/skills/epub-authoring-export/SKILL.md`

## Goal

Exported EPUB 3 packages carry EPUB Accessibility 1.1 discovery metadata and a
landmarks nav, authors get non-misleading guidance and a pre-publish advisory,
and nothing overclaims conformance.

## Actions

- **Schema** (`packages/schema`): `AuthorPublicationSchema` gained an optional
  `accessibility` object (`accessModes`, `sufficientAccessModes`, `features`,
  `hazards`, `summary`, optional `conformance`). The conformance claim must
  match the §3.5.2 pattern and requires a non-empty evidence note (ADR-1017 —
  claims without evidence must not be published).
- **Packager** (`packages/reader-core/src/packager/`): new
  `accessibility-metadata.ts` emits only author-declared `schema:*` /
  `dcterms:conformsTo` / `a11y:*` OPF metadata (never inferred) and generates
  the `epub:type="landmarks"` nav (toc + first spine document as
  `bodymatter`). `page-list` is emitted only when page breaks are authored;
  the authoring vocabulary has none.
- **Advisory**: new `accessibility-advisory.ts` reports missing alt text,
  heading-level skips, and missing discovery metadata as advisory-only
  warnings. The worker exposes
  `GET /api/author/books/:id/accessibility-advisory` against the staged draft
  and includes the advisory in the publish response; publication is never
  blocked and the wording never asserts certification.
- **Web** (`apps/web`): `MetadataModal` gained an Accessibility section
  (checkboxes for vocabularies, summary, opt-in conformance fields with
  evidence guidance); `PublishModal` renders the advisory panel pre-publish
  and post-publish. All strings localized across all 13 locale files.

## Verification

- `pnpm --filter @do-epub-studio/reader-core test:unit` (670 passed, includes
  new packager round-trip and advisory tests).
- `pnpm --filter @do-epub-studio/worker test:unit` (720 passed; advisory
  endpoint, publish response, contract snapshot).
- `pnpm --filter @do-epub-studio/web test:unit` (1770 passed), `pnpm
--filter @do-epub-studio/shared test:unit` (210 passed).
- EPUBCheck conformance of packaged output is enforced by the CI fixtures job
  (`scripts/check-epub-fixtures.mjs`); skipped locally (no Java runtime).
