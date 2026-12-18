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
