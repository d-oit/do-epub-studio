# GOAP-314: Restore live demo login on the advertised Render origin

**Status:** IN PROGRESS — live browser evidence pending under [#1652](https://github.com/d-oit/do-epub-studio/issues/1652).
**Tracking:** [Issue #1014](https://github.com/d-oit/do-epub-studio/issues/1014) (closed).
**Decision:** [ADR-1022](1022-adr-api-capable-demo-origin.md).
**Related:** #1261, ADR-252, ADR-1014, `docs/runbooks/infrastructure-setup.md`.

## Goal

The user-specified origin `https://do-epub-studio.onrender.com` must complete **Try the demo** sign-in and reach the authorized demo reader/book. Do not silently substitute another origin or treat the static SPA as a successful API deployment.

## Original failure before the rewrite

- A real browser opened `/login`, which resolved to `/index.html`. After clicking **Try the demo** and waiting, the sign-in form remained visible; no reader route was reached.
- `GET https://do-epub-studio.onrender.com/api/health` returned `HTTP/2 301`, `Location: /index.html`, and `Content-Type: text/html`.
- `GET https://do-epub-studio.onrender.com/_routes.json` returned a manifest containing `include: ["/api/*"]`. That static response does not prove the Pages Function executed; the health request is the runtime check.
- The repository runbook describes Cloudflare Pages Functions as the current API-serving architecture. ADR-252 explicitly rejected using Render static hosting to execute the Cloudflare-native Worker.

## Implemented route

PR #1580 added preview CORS support. [PR #1582](https://github.com/d-oit/do-epub-studio/pull/1582)
reports the standalone demo Worker, isolated preview D1/R2 data and Render
rewrite. The rewrite preserves the API prefix and takes precedence over the SPA
fallback. Health JSON and a demo session were observed through Render.
Use the [standalone Worker runbook](../docs/runbooks/demo-preview.md#standalone-demo-worker-for-the-render-origin)
for the deployed topology. Keep production demo rejection in place.

## Remaining acceptance

[PR #1625](https://github.com/d-oit/do-epub-studio/pull/1625) added the
[live demo workflow](../.github/workflows/e2e-live.yml). Its PR report lists
the live tests without executing the browser journey. Link a passing run
and tested revision under #1652 and #1014 before closing this plan.

- [ ] Confirm health and catalog JSON on the advertised origin in the same run.
- [ ] Use **Try the demo** to reach the authorized reader and verify the same-origin file response and readable chapter text.
- [ ] Record the runtime and result without session tokens or signed URLs. Keep mock and live results separate.

## Live E2E evidence (dispatched lane)

Dispatched `.github/workflows/e2e-live.yml` on `main` per issue #1652 (no
prior successful run existed; the public demo origin stays isolated from
production):

- Run: https://github.com/d-oit/do-epub-studio/actions/runs/50264368795
  (workflow_dispatch, default origin, head `6c5ab4db15c0a69cba45c0aef6ddb90333061139`, started 2026-12-18T09:15:18Z).
- Outcome: **failed** — 4 passed, 1 flaky, 2 failed, 9 did not run (serial
  mode aborts the remaining specs after the first failure).
- Failed: `apps/tests/demo-live.spec.ts:36` "renders the feature bullets
  without interaction" — strict-mode violation: `getByText('Responsive EPUB
reading')` resolved to 2 elements (duplicated feature text in the served
  DOM). `apps/tests/demo-live-viewports.spec.ts:103` "admin book list stays usable
  at every viewport" — `locator.click` timeout (15s) at `/admin/login`.
- Flaky: `apps/tests/demo-live-viewports.spec.ts:79` "reader toolbar and
  content stay usable at every viewport" — first attempt timed out waiting
  for `/read/demo` (URL stayed at `/login`, 20s); passed on retry.
- Not exercised by this run (aborted before execution): demo reader sign-in
  reaching `/read/…`, same-origin EPUB file response, readable chapter
  content, and the remaining viewport matrices. The `/api/health` and
  catalog JSON assertions did not report failures in this run's summary.
- Index status: **stays IN PROGRESS** — the remaining-acceptance checklist
  above is not met; the two failed specs are in-repo remediation, while the
  API-route and isolated-runtime steps stay blocked by missing
  Cloudflare/Render operator access (#1652, #1014). No session data or
  signed URLs are quoted; the run report artifact retains full traces.
