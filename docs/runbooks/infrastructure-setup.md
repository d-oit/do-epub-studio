# Infrastructure Setup Runbook

This runbook documents the steps to set up production infrastructure for
d.o.EPUB Studio. It is intended for operators with access to the
Cloudflare dashboard.

## Deployment model (GOAP-252 / issue #1482)

The app is served entirely by **Cloudflare Pages** — the build runs on
Cloudflare directly (Pages Git integration, see root `wrangler.toml`):

| Surface        | How it's served                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Frontend (SPA) | Pages Git integration builds `apps/web/dist`                                                                           |
| API (`/api/*`) | Pages Functions (`apps/web/functions/api/[[path]].ts`) re-serves the existing Worker's Hono app on the **same origin** |

Because the API shares the frontend's origin, production needs **no separate
Worker deployment, no `VITE_API_BASE_URL`, and no CORS** — the web app's
production default (`window.location.origin`) already targets same-origin
`/api/*`. This is the **only canonical production topology**.

### Supported / unsupported hosts

- **Supported:** Cloudflare Pages (frontend + Pages Functions for `/api/*`).
  The API is deployed by the same Pages deployment; nothing else may serve it.
- **Unsupported: Render, Vercel, Netlify, GitHub Pages** — static SPA hosts
  whose catch-all fallback serves `index.html` at `/api/*`. Incident **#1014**
  hit exactly this: Render returned `200` HTML at `/api/*`, breaking catalog,
  authentication, and reader loading. These hosts are rejected by the
  build-time API-origin guard (apps/web/src/config/api-origin.ts) and by the
  deploy-smoke origin validation; `vercel.json` now 404s `/api/*` instead of
  rewriting it to the SPA or a proxy.

### API-origin rule (build-time)

Builds resolve the API origin as follows (`apps/web/src/config/api-origin.ts`,
enforced by the `api-origin-build-guard` plugin in `apps/web/vite.config.ts`):

1. `VITE_API_BASE_URL` set and valid → the frontend calls that origin.
   Valid means: absolute http(s) URL, no path/query/fragment/credentials, no
   placeholder (`example.com`, `*.workers.dev`, `*.worker.dev`, angle
   brackets), and in production `https` and not a known SPA-only host
   (`onrender.com`, `vercel.app`, `netlify.app`, `github.io`).
2. Missing/empty → same-origin `/api/*` (Pages Functions assumed). This
   fallback is only sound on the canonical topology; on any other host it must
   fail the deployment gate, never silently ship.
3. Anything else → the build fails with a clear diagnostic. The release
   workflow applies the identical validation to the deploy target before and
   after deploying.

Cloudflare resources (D1, R2, KV) are bound to the Pages project by the **root
`wrangler.toml`** — bindings set through the dashboard/API
(`deployment_configs`) were not applied to Git-integrated builds (issue #1014),
and keeping them in the file makes the production and preview resources
reviewable in code. Secrets stay in the dashboard. The Worker's `wrangler.jsonc`
is still used for **local dev** (`wrangler dev`) and tests only.

---

## Prerequisites

- Cloudflare account with access to the d.o.EPUB Studio zone
- `wrangler` CLI installed and authenticated (`wrangler login`) — only needed
  for local dev and one-time resource provisioning
- Node.js 20+ and pnpm

---

## 1. Cloudflare Email Sending Binding

> Email Sending is **not** a supported Pages Function binding. Invitation
> delivery therefore uses the hybrid ADR-284 path: when `EMAIL_SEND` is
> unavailable, the admin sees `manual_copy_required` and copies a one-time link.
> Recovery email still falls back to `LoggingEmailTransport` (logged, not
> delivered); do not present that path as delivered email. If automated email
> is required, deploy the Worker standalone (see `apps/worker/wrangler.jsonc`)
> and point the frontend at it via `VITE_API_BASE_URL`.

---

## 2. D1 Database (runtime DB)

The API's runtime database is **D1** (`env.DB`, see
`apps/worker/src/db/client.ts`). The 18 migrations live in
`packages/schema/migrations/` (wired via `migrations_dir` in
`apps/worker/wrangler.jsonc` for local use).

### Provisioning

```bash
# Create the production database
pnpm exec wrangler d1 create do-epub-studio
# → note the returned database_id

# Apply all migrations
pnpm --filter @do-epub-studio/worker exec wrangler d1 migrations apply do-epub-studio --remote
```

### Bind to the Pages project

In the Cloudflare dashboard → your Pages project → **Settings → Bindings →
Add → D1 database**:

- Variable name: `DB`
- D1 database: `do-epub-studio`

Redeploy the project for the binding to take effect.

### Verification

```bash
pnpm exec wrangler d1 execute do-epub-studio --remote --command="SELECT COUNT(*) FROM books"
pnpm --filter @do-epub-studio/worker exec wrangler d1 migrations list do-epub-studio
```

### Preview database

Preview deployments bind their **own** database from
`[env.preview.d1_databases]` in the root `wrangler.toml`
(`do-epub-studio-preview`). Preview is the only environment that opens the demo
gates (`DEMO_LOGIN_ENABLED=1`, `DEMO_ACCOUNTS_PROD_ALLOWLIST=demo-preview`).
The explicit [preview demo setup](demo-preview.md) provisions the accounts,
reader grant and readable sample EPUB **there**, after validating isolation:

```bash
# once per account; keep the returned id in wrangler.toml [env.preview]
pnpm exec wrangler d1 create do-epub-studio-preview
# from the repository root; [env.preview] declares the DB and its migrations_dir
pnpm exec wrangler d1 migrations apply DB --remote --env preview
```

Production binds `do-epub-studio` only and must stay free of demo rows. Both
dedicated demo endpoints and ordinary demo credential sign-in enforce the
environment policy. Keep the databases separate even with those guards.

> **Note:** `TURSO_DATABASE_URL` / `@libsql/client` is only used by the
> standalone demo-account seed script (locally pointed at the D1 sqlite file —
> see `docs/setup-local.md` §4) and the demo-login fail-closed detection. The
> Turso service is not used; the API's runtime DB is D1. Production demo login
> is disabled regardless (fail-closed, ADR-233/244).

---

## 3. R2 Bucket

### Account Activation (Prerequisite)

R2 Object Storage requires explicit subscription activation in the Cloudflare Dashboard
before buckets can be listed or created. If not activated, the Cloudflare API rejects
requests with error `10042: Please enable R2 through the Cloudflare Dashboard`.

1. Visit the Cloudflare Dashboard: `https://dash.cloudflare.com/<account_id>/r2/overview`
2. Click **Enable R2** / add the R2 subscription to the account.

### Creation

```bash
pnpm exec wrangler r2 bucket create do-epub-studio-books
pnpm exec wrangler r2 bucket create do-epub-studio-books-preview
```

### Bind to the Pages project

The root `wrangler.toml` declares `BOOKS_BUCKET` for production and preview.
Preview uses `do-epub-studio-books-preview`; it must never use the production
bucket. Config-file bindings are the source of truth for Pages deployments.

Set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the operator's
environment. `wrangler login` alone is insufficient for this preflight: use an
API token with read access to the configured D1 databases, KV namespace and R2
buckets. The check fails closed when credentials are absent or the API cannot
verify a resource:

```bash
pnpm preflight:cloudflare
```

Cloudflare references: [Pages Wrangler configuration](https://developers.cloudflare.com/pages/functions/wrangler-configuration/),
[Pages Functions bindings](https://developers.cloudflare.com/pages/functions/bindings/),
[R2 bucket creation](https://developers.cloudflare.com/r2/buckets/create-buckets/).

---

## 4. KV Namespace

### Creation

```bash
pnpm exec wrangler kv namespace create CACHE_KV
# → note the returned id
```

### Bind to the Pages project

Dashboard → Pages project → **Settings → Bindings → Add → KV namespace**:

- Variable name: `CACHE_KV`
- KV namespace: the created namespace

---

## 5. Environment Variables & Secrets (Pages dashboard)

Set on the Pages project (Settings → Environment variables; use secrets for
sensitive values):

```text
SESSION_SIGNING_SECRET        # random hex (signed URLs + token HMAC)
INVITE_TOKEN_SECRET           # random hex (magic-link JWT signing)
APP_BASE_URL                  # https://do-epub-studio.pages.dev (frontend origin)
ENVIRONMENT                   # production
WEBAUTHN_RP_ID                # do-epub-studio.pages.dev
WEBAUTHN_ORIGIN               # https://do-epub-studio.pages.dev
```

`VITE_API_BASE_URL` is **not required** for the canonical deployment (the web
app uses same-origin `/api/*`). Set it only to point at a standalone API host
(e.g. a separately deployed Worker); it must be a valid https origin with no
placeholder and no SPA-only host — otherwise the build fails. The release
workflow reads `VITE_API_BASE_URL` and `PAGES_URL` from repository variables
(Settings → General → Variables), so they are reviewable in the workflow.

> **CORS / allowed origins:** the canonical topology is same-origin — no CORS
> is required, and the API does not emit permissive CORS headers. If a
> separate API origin is configured via `VITE_API_BASE_URL`, the Worker's
> CORS handling (see the Worker source) must allowlist exactly the frontend
> origin deployed; never `*`.
> **DNS / routing:** `do-epub-studio.pages.dev` is the production origin
> (`APP_BASE_URL`, `WEBAUTHN_ORIGIN`, `PAGES_URL`). Preview deployments get a
> `*.pages.dev` preview URL; the Pages Function wrapper derives the preview
> origin per deployment (see `apps/web/functions/api/[[path]].ts`), so demo
> links and WebAuthn ceremonies stay on the preview origin.
> The demo login policy below also applies to every deployment:
> **Demo Login Policy (ADR-1014):** `ENVIRONMENT=production` always rejects demo
> login; adding an allowlist never overrides it. Use an isolated preview for
> public demonstrations. Root `wrangler.toml` sets its runtime demo flags;
> the [preview setup](demo-preview.md) supplies accounts, book content and
> optional admin enablement. Preview builds must set
> `VITE_DEMO_LOGIN_ENABLED=1` to show the admin demo controls. Runtime flags do
> not change an already-built frontend.

Secret generation:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> The `RATE_LIMITER` Durable Object cannot be created inside a Pages project,
> so general API rate limiting fails open (documented in
> `apps/worker/src/lib/rate-limit-client.ts`). Invitation acceptance uses the
> additive D1 bucket fallback in migration 0018; the rest of the API still
> works without the Durable Object.

---

## 6. Deploy

Nothing to deploy manually — pushing to the production branch triggers the
Cloudflare Pages build (frontend + `functions/`). To preview locally:

```bash
pnpm --filter @do-epub-studio/web build
pnpm exec wrangler pages dev apps/web/dist --compatibility-date=2026-05-30
```

Verify the API is live (same origin as the site):

```bash
curl -s https://do-epub-studio.pages.dev/api/health
# → {"ok":true,"service":"do-epub-studio-worker"}
```

### Release workflow gates (issue #1482)

`.github/workflows/release.yml` runs two API-routing gates:

1. **Smoke preview before promotion:** after building, the workflow deploys a
   release-`vX.Y.Z` branch deployment to Cloudflare Pages and runs
   `scripts/deploy-smoke.mjs --base-url <preview-url>` — health JSON, catalog
   JSON envelope, unauthenticated `401` JSON, and a non-HTML file endpoint.
   The `release` job depends on this gate.
2. **Smoke production after deploy:** the `release` job runs the same script
   against `PAGES_URL` (default `https://do-epub-studio.pages.dev`).

Both gates validate the API origin (placeholder/SPA-only/malformed origins
fail) and treat HTML-with-200 from any `/api/*` route as a hard failure
(incident #1014). Run the smoke locally against any deployment:

```bash
node scripts/deploy-smoke.mjs --base-url https://do-epub-studio.pages.dev
```

### Rollback

Cloudflare Pages deployments are immutable; rollback = redeploy the previous
release tag. Tag `vX.Y.Z` → deploy a branch `release-vX.Y.Z` if the tag is
not yet on the production branch, or use the Pages dashboard's "Rollback to
this deployment" on the previous successful deployment (the smoke gate ran on
it, so it is a known-good artifact).

### Preview / production separation

- Preview bindings (`[env.preview.*]` in `wrangler.toml`) pin preview builds
  to the `do-epub-studio-preview` D1 and `do-epub-studio-books-preview` R2 —
  production's database and bucket are never reachable from previews.
- Preview is the only environment with demo gates
  (`DEMO_LOGIN_ENABLED=1`, `DEMO_ACCOUNTS_PROD_ALLOWLIST=demo-preview`).
- Always smoke the preview URL before promoting; never promote on "it worked
  locally".

---

## 7. Verification Checklist

After all infrastructure is configured, run through this checklist:

### Database

- [ ] `wrangler d1 execute do-epub-studio --remote --command="SELECT COUNT(*) FROM books"` returns successfully
- [ ] All 18 migrations applied (`pnpm --filter @do-epub-studio/worker exec wrangler d1 migrations list do-epub-studio`)
- [ ] Admin login works (validates Argon2id password hash)
- [ ] A reader or creator invitation can be created; manual copy-link delivery works when `EMAIL_SEND` is absent

### R2

- [ ] `wrangler r2 object list do-epub-studio-books` shows EPUB files
- [ ] Signed URL flow works: request → signed URL → file stream

### Health & API contract (GOAP-252)

- [ ] `GET https://do-epub-studio.pages.dev/api/health` returns `200` + `{"ok":true}`
- [ ] `GET https://do-epub-studio.pages.dev/api/catalog?limit=1` returns JSON, NOT HTML
- [ ] Login submit from the site returns a session, not "Invalid server response"
- [ ] A static path (e.g. `/robots.txt`) still serves the asset, not the API

### Security Headers

- [ ] All API responses include CSP, HSTS, and X-Content-Type-Options headers
- [ ] CSP does not contain `unsafe-inline` for scripts
- [ ] traceId is present in all error responses

### Assistance assets under the enforced CSP (F10, GOAP-290/296)

The enforced CSP restricts `connect-src` to `'self'` and Cloudflare
(`apps/web/public/_headers`). On-device assistance fetches the quantized model
on demand and ORT's `wasmPaths` from public CDNs, so verify on the deployed
origin in a real browser:

- [ ] "Prepare story and logic engine" on the creator workspace completes: the labelled model download and the ORT wasm fetch succeed under the enforced CSP
- [ ] When an origin is blocked, the panel reports the failure honestly and fabricates no finding
- [ ] Any admitted asset origin is an explicit, reviewed change to `connect-src` — never loosened ad hoc and never replaced by self-hosting multi-gigabyte assets without its own decision

### Telemetry

- [ ] `POST /api/telemetry` returns 202
- [ ] Telemetry events are persisted to `telemetry_events` table
- [ ] Admin audit view shows telemetry entries

---

## Appendix: Useful Commands

```bash
# View real-time logs (local dev)
pnpm exec wrangler tail

# Run a SQL query against D1 (remote)
pnpm exec wrangler d1 execute do-epub-studio --remote --command="SELECT * FROM audit_log LIMIT 10"

# List all R2 objects
pnpm exec wrangler r2 object list do-epub-studio-books

# Apply D1 migrations
pnpm --filter @do-epub-studio/worker exec wrangler d1 migrations apply do-epub-studio --remote
```

## Deployment diagnostics (agent preflight)

Distinguish CLI authentication from operation capability before declaring deployment access blocked:

1. Verify CLI identity (`render whoami`, `wrangler whoami`) and inspect installed help for the exact operation. An authenticated CLI may lack the operation (for example, route management); use an authenticated Dashboard or documented API path instead.
2. A missing API-key environment variable does not prove the CLI is logged out; request a key only if the chosen path requires it.
3. Follow repo-specific preflight gates: Wrangler OAuth does not replace Cloudflare's explicit token and account-ID requirement.
4. Never request secrets in chat.
