# System design — session-bound offline teardown

**Scope:** GOAP-1002 S1 local logout persistence and sync replay. This design does not change server authorization, signed-file policy, or deployed behavior.

## Component contracts

- **Auth store:** The current session token is the authority for local sensitive writes. Clearing or replacing it ends the previous session locally.
- **API client:** Track authenticated request _handles_ (never bearer-token strings) and abort them when the session token changes. Aborting a browser request does not prove the server did not already process it.
- **Offline writers:** Capture the owning token before asynchronous work and re-check it immediately before starting each IndexedDB write transaction, through the shared `captureSessionToken()` / `assertSessionToken()` helpers in `lib/offline/db.ts`. A stale operation rejects with `Session expired` instead of persisting after purge. A missing session keeps the pre-existing `Authentication required for sensitive offline storage` message.
- **Reader logout:** Cancel scheduled sync retries, clear auth state, then purge encrypted IndexedDB stores and the `book-content` cache. Auth-loss teardown already clears auth before its asynchronous purge.
- **Verification:** A deterministic local test delays encryption, performs auth loss and purge, releases encryption, and asserts the late write cannot recreate a row. API tests cover aborting in-flight authenticated requests on session change. A browser spec drives the visible sign-out control and asserts the seeded rows and the `book-content` cache are gone.

## Resolution and limits

This uses time separation for logout ordering and condition separation at each write boundary. Active-session writes remain available; work from a replaced session cannot commit locally. Existing sync session checks remain in place. An already accepted server mutation is outside the browser cancellation guarantee. No claim is made about cross-account ciphertext readability or production deployment.

## Implementation status (2026-10-20)

Implemented and locally proved. `analysis/triz-core-2026-10-20.md` records the two contradictions and their resolution; `plans/1002-goap-security-control-validation.md` records the proof commands and results.

## GOAP-1017 — EPUB Conformance, Annotation Interchange, and Accessibility Evidence

### Resolved architecture

- **EPUBCheck** runs only in a separately deployable Node/Java validation runner. The Worker enforces the shared archive-safety boundary, persists a revision-scoped pending report, and enqueues only the immutable revision/file identity. A durable Queue consumer streams the R2 object to the runner, writes the typed report, retries transient failures, and moves exhausted jobs to operator-visible recovery; admin retry re-enqueues. Persisted `(book file revision, SHA-256, validator version)` identity makes retries idempotent. The upload response never waits for EPUBCheck.
- **Publication accessibility** is a distinct, revision-scoped report: expose detected and missing EPUB Accessibility 1.1 (W3C Recommendation) metadata with OPF provenance, structural advisories, EPUBCheck 5.4.0 findings, and unresolved manual checks (EPUB Accessibility 1.2 Candidate Recommendation Draft, 12 September 2026, is tracked as forward-looking only). Automated results never assert certification. Reader-shell accessibility remains a separate WCAG 2.2 evidence stream.
- **EPUB capability support** is an explicit feature matrix with source-generated synthetic fixtures and observable tests. Unsupported/security-blocked capabilities receive a controlled explanation; evolving EPUB 3.4 material (W3C Candidate Recommendation Draft, 2 November 2026) is marked by its exact W3C status rather than treated as normative EPUB 3.3, and validator passes are kept distinct from reader rendering.
- **Annotation interchange** is a versioned EPUB Annotations 1.0 draft-profile adapter layered over the unchanged private annotation store/API. Strict schemas bound imports and extension data; CFI, quote context, stable publication identity, body, motivation, and creator/timestamp provenance are mapped without network dereferencing or HTML execution.
- **Fixture and accessibility testing** are segmented by trust boundary: EPUBCheck validates generated publication bytes in CI; axe scans app-owned reader/creator/admin DOM and the named EPUB iframe element; keyboard and assistive-technology procedures cover publication content without injecting scripts into its sandbox.

### TRIZ resolution

1. **Time/system separation:** the upload durably persists its revision and compact Queue job, then returns without running Java. A queue consumer invokes the isolated validator after the response; Cloudflare Queue retry/dead-letter behavior, plus admin retry, makes interruption recoverable. This preserves Worker latency and archive-safety rejection without spawning Java in the Worker.
2. **Segmentation/local quality:** the interchange adapter is draft-versioned and separate from internal DTOs; publication checks, manual review, and reader-UI checks are separately labeled evidence classes. No one class is represented as a full accessibility audit.
3. **Extraction/partial action:** deterministic metadata and structure checks report only what they can verify; semantic alternatives, reading order, and assistive-technology behavior remain explicit manual checks.
4. **Segmentation:** each synthetic EPUB fixture targets one or more named capabilities; fixture bytes and provenance are generated from committed source, never copyrighted books or personal data.

**New contradictions:** NONE unresolved. The external runner and production/preview Queue resources introduce operator configuration dependencies; bindings are declared and fail-closed preflighted, while missing runner configuration or processing failures remain visible and retryable rather than being treated as validation success.

## GOAP-1020 — Structured EPUB Authoring Workspace and EPUB 3 Export Pipeline

### Architecture contract (acceptance-gap follow-up, 2026-11-08)

The original feature section recorded intended behavior, not verified implementation. This contract resolves the gaps in `analysis/triz-core-2026-11-08.md`; the design resolutions are detailed in `analysis/triz-resolution-2026-11-08.md`. Required implementation and repository verification have passed; external screen-reader validation remains pending.

### Component contracts

- **Manuscript schema:** `AuthorPublication` stores title, ordered creators, language, stable identifier, description, publisher/rights, optional cover asset ID, ordered stylesheet asset IDs, and structured chapters. Chapter content remains an allowlisted semantic HTML fragment. `expectedVersion` is required on every draft write.
- **Draft lifecycle:** D1 `book_manuscript_drafts` remains the mutable draft store. A conditional versioned `UPDATE ... RETURNING` is the only save boundary; a stale version returns the latest draft with HTTP 409. The persisted `updated_at` is passed to packaging.
- **Authorization:** An independent `authoring_allowed` capability is stored on a book access grant and an explicit `author` invitation role sets only that capability. Reader/comment/offline rights and creator membership do not imply authoring. Each author request checks the active capability against the exact route `book_id`; global admins retain access. Book creation remains admin-only.
- **Assets:** A book-scoped D1 metadata row points to immutable R2 bytes under a generated asset ID. Raw uploads are bounded and MIME/signature-checked; accepted raster formats exclude SVG. CSS parsing rejects imports, at-rules, URLs, and unsafe declarations. Draft references use `asset:<uuid>` and can resolve only to assets owned by that same book. Cover and stylesheet selections are explicit metadata.
- **Packager:** `packageEpub3` is a pure browser/Worker/Node-safe function of publication, validated asset bytes, stable identifier, and persisted `modifiedAt`. It has no clock-derived fallback. ZIP output uses a fixed entry timestamp, an uncompressed first `mimetype`, a complete EPUB 3 manifest/spine/nav, cover-image metadata, stylesheet references, and generated local asset paths.
- **Publish:** Capture one saved draft version and its referenced asset bytes; package and synchronously run archive-safety validation; SHA-256 the exact bytes; store the immutable object at a digest-addressed R2 key; create a deterministic book-scoped revision ID; enqueue EPUBCheck asynchronously only for a new revision. Old revisions never depend on mutable draft assets.
- **Preview:** The safe AST renderer remains the immediate chapter-edit preview. An explicit “Preview book” action flushes pending autosave, dynamically loads the packager, builds an in-memory EPUB, and loads it through `createEpubLoader` with production sanitization and blocked external resource policy. The rendition exists only while the preview is mounted; no packaging occurs on keystrokes.
- **Web interface:** Admins and explicit book authors use the same workspace. Metadata fields, asset management, chapter actions, preview frames, and errors have accessible names/states. New user-facing controls use the app's translation catalogs. Asset object URLs are revoked on replacement/unmount.

### Interfaces and trust boundaries

1. `AuthorPublicationSchema` validates the draft shape; the Worker additionally verifies that cover, stylesheet, and `asset:<uuid>` references belong to the current book before save/publish.
2. The author asset API accepts bounded raw bytes and returns metadata. Browser retrieval uses the authenticated, book-scoped endpoint; R2 keys are never accepted from the client.
3. The packager receives validated `{ id, mediaType, data }` assets and required `{ identifier, modifiedAt }` options. It resolves asset IDs to generated archive paths; author strings cannot choose ZIP entry names.
4. Publish snapshots the package bytes before archive validation/storage. The revision digest, R2 object key, DB identity, and async validator job all refer to those exact bytes.
5. Admin grant/invitation changes revoke existing sessions; author middleware still rechecks the active grant on each operation.

### Required verification

- Schema and package tests cover required versioning, metadata boundaries, asset reference/path resolution, hostile HTML/CSS rejection, deterministic ZIP bytes, stored first `mimetype`, and package metadata.
- Worker tests cover atomic save races/stale conflicts, admin/author/read-only/creator/cross-book access, grant revocation, MIME/signature/size failures, and content-addressed immutable publish with async validation queue behavior.
- Reader-core integration loads the generated EPUB with `createEpubLoader` and asserts metadata, ordered TOC/spine, and local image/stylesheet entries.
- Chromium and WebKit E2E passed for metadata, asset, chapter, full-reader-preview, conflict, and publish flows; axe plus keyboard checks passed on the author surface.
- Full monorepo quality gate passed (lint, typecheck, coverage tests, build, and smoke E2E); PR merge remains subject to human approval.

### Status

Implemented and verified (GOAP-1020 COMPLETE; evidence in
`plans/archive/1020-goap-epub-authoring-workspace-and-packager.md`). The authoring
workspace, packager, author routes, and production-reader preview are live; the
Chromium authoring E2E re-ran green on 2026-11-16. Full IFR/separation rationale
and secondary-contradiction check: `analysis/triz-resolution-2026-11-08.md`.

## GOAP-1020 Follow-up — parser worker startup readiness

### Architecture contract (2026-11-16)

The production EPUB loader remains the only author-preview parser. `EpubParserWorkerPool` queues parse requests until a new module Worker sends its existing `ready` handshake, then transfers byte buffers without copying. The pool gives the Worker five seconds to become ready. If that exact Worker remains unready at the deadline, terminate and clear it, then run the existing bounded `fallbackParse()` for every queued request while their original bytes remain available. A pre-ready `onerror` uses the same fallback path; an error after readiness continues to reject pending parses.

The fallback calls the same `validateArchive()` safety boundary. This changes neither EPUB bytes nor loader API and prevents a Worker that emits neither `ready` nor `error` from holding preview loading until the outer 30-second timeout.

### TRIZ resolution

`analysis/triz-core-2026-11-16.md` records the verified no-handshake failure and its availability/responsiveness contradiction. `analysis/triz-resolution-2026-11-16.md` resolves it through time separation: queue source bytes until the Worker is ready, then transfer them, or retain them for the existing fallback when the readiness deadline expires. The Worker remains preferred, and no unresolved secondary contradiction was identified.

## GOAP-1020 Follow-up — responsive author preview

### Architecture contract (2026-11-16)

After the EPUB rendition is displayed, `AuthorEpubPreview` observes the preview container with `ResizeObserver`. It calls `EpubRenditionHandle.resize(width, height)` only when positive dimensions change. The handle clears current EPUB.js views and calls `resize` so the default manager recreates the current CFI at the new dimensions; the preview's `displayed` listener restores the iframe's accessible title after replacement. Effect cleanup disconnects the observer.

### TRIZ resolution

`analysis/triz-core-2026-11-16.md` records the reproducible zero-sized iframe after a dynamic viewport resize. `analysis/triz-resolution-2026-11-16.md` resolves it through condition-based dynamicity: resize the existing rendition in response to container size changes. The handle clears stale views before resizing so the current CFI is recreated at the new dimensions. Zero dimensions are ignored, the outer preview container avoids a resize feedback loop, and the displayed listener restores the iframe title. No secondary contradiction remains.

### Status

Implemented and verified 2026-11-16. Unit coverage: `AuthorEpubPreview.test.tsx` drives the observer and asserts a single `resize(356, 572)` plus title restoration on a replaced iframe; `epub-loader.test.ts` asserts `clear()` runs before `resize()`. Browser coverage: the authoring E2E resizes an open preview to 768×1024 and 390×844 and asserts positive iframe dimensions, the accessible title, chapter text, and no horizontal overflow; a live Demo Book preview reproduced the same result at both sizes.

The zero-size measurement had a second, independent cause: `sanitizeEpubDocument` replaced `<html>`'s children, detaching the `document.body` that epub.js had captured in `Contents` before the content hook ran, so `Contents.textSize()` reported 0×0 and `expand()` reframed the view to zero. Both sanitizer paths now splice the sanitized clone's children into the live `<head>`/`<body>` and mirror their attributes; `sanitizer.test.ts` asserts element identity on the DOMPurify pass and on a cache hit, and the full reader-core suite (576 tests) plus the reader browser specs pass.

## GOAP-1432 — EPUB Annotation Re-export

### Component contracts

- **Export contract:** `ExportQuerySchema` accepts `markdown`, `html`, and `epub`; Markdown remains the default. Markdown/HTML JSON responses stay unchanged. EPUB is a bounded `application/epub+zip` attachment with a static safe filename.
- **Package transformation:** A reader-core helper preserves original chapter/resource bytes and package metadata values; adds one escaped XHTML appendix, OPF manifest/spine references, and EPUB 3 TOC navigation (or EPUB 2 NCX navigation). It performs no network access.
- **Locator handling:** A link is generated only from a normalized exact manifest/spine target and a supported CFI that agrees with that target. Stale-revision, orphaned, needs-review, malformed, missing, or ambiguous locations remain visibly unresolved with available chapter/quote context.
- **Bounds:** Source compressed ≤8 MiB, source expanded ≤16 MiB, generated compressed ≤10 MiB, generated expanded ≤24 MiB, ≤2,000 entries, ≤500 annotations, and ≤1 MiB aggregate annotation text. Reject rather than truncate. ZIP output is bounded during generation.
- **Worker validation:** Reuse reader authentication, `assertBookAccess`, global rate limiting, and user-scoped annotation queries. Select the latest `book_files` revision as the reader does; verify R2 size against D1; run strict archive checks and the existing token-authenticated EPUBCheck runner synchronously. Missing runner, unsafe archive, runner/schema/SHA mismatch, or EPUBCheck error never returns success.
- **Reader UI:** Add a localized accessible format selector. Keep the existing local Markdown path. HTML/EPUB use the authenticated export route; EPUB Annotations JSON interchange remains separate.
- **Verification:** Package tests cover source fidelity, navigation/locators, unresolved records, escaping, malformed packages, and caps. Worker tests cover formats, permissions, R2 and validator failures. Integration loads generated output with the production reader and validates the exact bytes with EPUBCheck.

### TRIZ resolution

`analysis/triz-core-1432.md` identifies the fidelity/memory, locator/safety, validator availability, and offline/API contradictions. `analysis/triz-resolution-1432.md` resolves them through explicit caps, additive packaging, verified internal navigation with unresolved fallback, fail-closed synchronous validation, and separate local/server paths. See `plans/1432-adr-epub-annotation-reexport.md` for accepted limits and tradeoffs.

**Status:** Architecture resolved; implementation and verification in progress.

## GOAP-314 — Render demo API origin

### Component contracts

- **Render Static Site:** Keep `https://do-epub-studio.onrender.com` as the browser origin. Rewrite `/api/*` to the stable `demo-preview` Pages API alias; keep the frontend API base same-origin so health, catalog, and login requests stay on the Render URL.
- **Pages preview API:** Bind only the isolated preview D1/R2 resources, retain `DEMO_LOGIN_ENABLED=1`, and allow exactly `https://do-epub-studio.onrender.com` through `CORS_ALLOWED_ORIGIN`. This CORS exception is required for signed EPUB file responses fetched directly from Pages; production does not receive it.
- **Provisioning:** Run the mandatory Cloudflare preflight before preview deploy or seed. Seed only the preview reader, grant, book, and EPUB object.
- **Verification:** Require onrender health/catalog JSON, a real **Try the demo** click reaching the reader, and readable EPUB content fetched from preview R2. Keep the plan open until each live criterion passes.

### TRIZ resolution

**IFR:** The demo works on the required Render origin without wildcard CORS, production demo access, or production data.

**Separation:** Condition separation — the exact Render origin is allowed only in the isolated Pages preview environment; production keeps the default same-origin allowlist and demo gate.

**Solution:** A Render rewrite proxies `/api/*` to the stable Pages preview alias. Preview CORS adds one exact origin for the signed-file fetch; all other origins continue to receive the Pages origin and fail browser CORS checks.

**Why better:** The browser retains the user-required origin while the Worker and demo content remain on the supported Cloudflare runtime and isolated preview resources.

**New contradictions:** NONE identified in the design. The live browser journey must still verify proxy method/header forwarding and cross-origin signed-file retrieval before GOAP-314 closes.

## GOAP-316 — Automated release governance

### Component contracts

- **Derivation:** `release-manager.mjs` derives SemVer and changelog entries
  from commits since the highest reachable release tag, applying the
  repository's pre-1.0 and three-commit batch rules.
- **Proposal:** `auto-release.yml` accepts only successful push CI for the
  current `main` SHA and prepares/pushes a release branch with `GITHUB_TOKEN`.
  A maintainer opens or reopens its PR so normal PR checks run; open PR branches
  are not updated by the bot. The workflow never merges.
- **Candidate/recovery:** `release.yml` is manually dispatched from `main`.
  Candidate mode requires the exact current-main SHA and an absent tag;
  recovery requires an existing tag and reuses its commit payload. Only the
  release job writes a new tag, after all gates and artifact construction.
- **Receipt:** Completion requires the exact five published assets, passing
  production smoke, checksum/provenance verification, and a successful
  `release/verified/vX.Y.Z` status. The latest reachable tag without a valid
  receipt blocks later releases.
- **Scope:** Release workflow verifies the production API but does not deploy
  the Cloudflare Worker.

### Verification

Unit tests cover deterministic version derivation, changelog generation,
receipt identity, exact assets, and fail-closed API facts. The release Bats
lane runs those tests; `validate-workflows.sh`, strict recorded do-harness
verification, and the repository quality gate validate the complete workflow.
