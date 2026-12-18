# Deploy and provision the demo preview

Use a disposable Cloudflare Pages **preview**, with its own D1 database and R2
bucket. Production always rejects demo login, including the public demo
passwords used through the ordinary sign-in forms. An allowlist does not
override `ENVIRONMENT=production` (ADR-1014).

## Provision the resources

From the repository root, authenticate Wrangler using your normal Cloudflare
credentials and create resources if they do not already exist. (Note: R2 Object
Storage must be enabled in the Cloudflare Dashboard first; otherwise Wrangler
returns error `10042: Please enable R2 through the Cloudflare Dashboard`):

```bash
pnpm exec wrangler d1 create do-epub-studio-preview
pnpm exec wrangler r2 bucket create do-epub-studio-books-preview
```

Record the actual preview database ID under `env.preview.d1_databases` in
`wrangler.toml`. Its ID and name must differ from the production `DB`. The
preview `BOOKS_BUCKET` must also differ from production. The provisioning
command refuses shared or missing bindings before it applies migrations.

Configure separate preview `SESSION_SIGNING_SECRET` and `INVITE_TOKEN_SECRET`
secrets in the Pages dashboard. Keep server secrets out of `VITE_*` variables.
The checked-in preview configuration supplies `ENVIRONMENT=preview`,
`DEMO_LOGIN_ENABLED=1`, `DEMO_ACCOUNTS_PROD_ALLOWLIST=demo-preview`, and
`CORS_ALLOWED_ORIGIN=https://do-epub-studio.onrender.com`. This exact CORS
exception is preview-only and allows the demo reader to fetch signed EPUB files
from the Render origin.

## Seed accounts and a readable EPUB

Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` through your normal
secret manager. Wrangler's interactive login alone is not an API token for
preflight. The token needs read access to every declared D1, KV, and R2 resource
plus the preview D1/R2 permissions required by seeding. Run the mandatory
remote check before deployment or seeding:

```bash
pnpm preflight:cloudflare
node scripts/seed-demo-preview.mjs --remote
```

The seed command is never a production deployment hook.

It applies pending D1 migrations, seeds the reserved reader and disabled
administrator, generates a two-chapter EPUB, uploads it to preview R2 and
records the `book_files` metadata. Existing non-demo accounts and books with
the requested slug cause refusal. Repeating the command revokes prior demo
sessions and reuses the sample content identity.

To demonstrate administrator features on this disposable preview, explicitly
enable that account:

```bash
node scripts/seed-demo-preview.mjs --remote --enable-admin
```

The default remains disabled outside local development. The administrator can
modify this preview's data; do not point it at real user content. Rerunning
without `--enable-admin` disables the account again.

Public demo credentials are `demo.reader@example.local` /
`demo-reader-password` and `demo.admin@example.local` / `demo-admin-password`.
Optional `DEMO_READER_PASSWORD` and `DEMO_ADMIN_PASSWORD` environment overrides
must match the corresponding frontend `VITE_DEMO_*_PASSWORD` build inputs if
credential autofill is used. Passwords are stored only as Argon2id hashes.

## Build and deploy the preview

```bash
VITE_DEMO_LOGIN_ENABLED=1 pnpm build
pnpm exec wrangler pages deploy apps/web/dist --project-name=do-epub-studio --branch=demo-preview
```

Use a preview branch, never the Pages project's production branch. The
Lighthouse PR workflow also enables demo UI for its preview builds. The
frontend flag shows the admin controls; it cannot enable an account or bypass
the server policy. Rebuild after changing frontend flags.

The repository-root `functions/` entry makes `/api/*` available when Wrangler
runs from the root. Pages preview requests derive signed-file links and
WebAuthn origins from their own deployment URL, so they never fetch sample
content from the production site.

For the required Render demo, the `/api/*` rewrite target is the standalone
demo Worker (see "Standalone demo Worker for the Render origin" below):
`https://do-epub-studio-worker-demo.<subdomain>.workers.dev/api/*`, priority 0,
ahead of the SPA fallback. Do not set `VITE_API_BASE_URL`: API calls remain
same-origin on Render. Signed file URLs resolve against the Worker's
`APP_BASE_URL` (the Render origin), so the browser fetches them same-origin
through the same rewrite. Leave production CORS unchanged.

## Verify the deployed demo

Run against the preview URL printed by Wrangler, using the default demo slug
and credentials, after explicit administrator enablement:

```bash
E2E_DEMO_PREVIEW_URL=https://<preview>.do-epub-studio.pages.dev \
  pnpm exec playwright test --project=demo-preview
```

This dedicated lane calls the real API. It checks the reader demo button,
autofill followed by ordinary credential sign-in, actual chapter text from the
R2 EPUB, same-origin file retrieval and admin entry. It starts no local web
server and is excluded from the mocked test projects.

This dedicated lane uses the Pages preview URL and does not prove the Render
rewrite. The GOAP-314 live check must run from
`https://do-epub-studio.onrender.com` and include the actual demo-reader EPUB
fetch.

For a disposable local provisioning check:

```bash
node scripts/seed-demo-preview.mjs --local --persist-to /tmp/epub-demo-preview --enable-admin
```

That command uses Wrangler's local D1/R2 emulation and needs no Cloudflare
credentials. Serve a local Pages preview with the same state and preview
bindings when running the browser lane locally. A successful account seed,
health response or reader toolbar alone is insufficient evidence of readable
book content.

## Diagnose failures

- `403 DEMO_DISABLED`: verify preview runtime flags, marked demo users, account
  state, demo book and live grant. Production refusal is expected.
- Admin button absent: rebuild with `VITE_DEMO_LOGIN_ENABLED=1`.
- Admin login denied after seed: use `--enable-admin` only for the disposable
  preview. Existing MFA enrollment still requires the normal MFA login flow.
- EPUB file missing: verify preview R2 binding and run the full preview
  provisioning command. The legacy account-only seed creates a placeholder.
- `429 TOO_MANY_REQUESTS`: wait for the demo login window to reset. Pages uses
  the D1 fallback when a rate-limiter Durable Object is not bound.

Cloudflare references: [Pages configuration and preview overrides](https://developers.cloudflare.com/pages/functions/wrangler-configuration/),
[Functions directory placement](https://developers.cloudflare.com/pages/functions/get-started/),
and [D1 parameterized REST queries](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/).

## Standalone demo Worker for the Render origin

The public demo surface `https://do-epub-studio.onrender.com` is a static
Render site: it cannot run Pages Functions, and its default SPA fallback is
exactly the incident #1014 failure mode (HTML at `/api/*`). The demo there is
served by the dedicated standalone Worker declared under `[env.demo]` in
`apps/worker/wrangler.jsonc` — bound to the SAME isolated preview D1/R2 this
runbook provisions, never production storage. ADR-1014 holds: the Worker runs
`ENVIRONMENT=preview` with the demo gates on; production resources and
production demo rejection are untouched.

Deploy it (wrangler OAuth or an API token with Workers/D1/KV write):

```bash
pnpm --filter @do-epub-studio/worker exec wrangler deploy --env demo
openssl rand -hex 32 | pnpm --filter @do-epub-studio/worker exec wrangler secret put SESSION_SIGNING_SECRET --env demo
openssl rand -hex 32 | pnpm --filter @do-epub-studio/worker exec wrangler secret put INVITE_TOKEN_SECRET --env demo
```

Seed the demo data it serves with the same provisioning flow as above
(`--local` when only wrangler OAuth is available, then replay the rows into
`do-epub-studio-preview` with `wrangler d1 execute --remote` and put the
generated EPUB into `do-epub-studio-books-preview`).

Then route the Render origin's `/api/*` to the Worker with ONE rewrite rule
(Render Dashboard → the static site → Redirects/Rewrites, or
`POST /v1/services/{serviceId}/routes` with a Render API key). The destination
must repeat the `/api` prefix — Render substitutes the wildcard capture, so a
bare `/*` destination would drop it — and it must be the first rule the site
applies (verified live):

| Field       | Value                                                              |
| ----------- | ------------------------------------------------------------------ |
| Type        | Rewrite                                                            |
| Source      | `/api/*`                                                           |
| Destination | `https://do-epub-studio-worker-demo.<subdomain>.workers.dev/api/*` |
| Priority    | `0`                                                                |

The SPA fallback MUST be a **rewrite**, never a redirect: a `redirect
/* → /index.html` answers 301, the SPA boots at `/index.html`, the router sees
an unknown route, and every deep link (`/login`, `/read/*`, `/admin/login`)
renders the wrong surface (GOAP-314 remediation 2026-12-18 — this was the
live-E2E "admin click timeout"). The second rule is therefore:

| Field       | Value         |
| ----------- | ------------- |
| Type        | Rewrite       |
| Source      | `/*`          |
| Destination | `/index.html` |
| Priority    | `1`           |

Manage both rules atomically with `PUT /v1/services/{serviceId}/routes` (the
body is a bare JSON array; rule priority follows list order). The demo UI also
needs the build-time `VITE_DEMO_LOGIN_ENABLED=1` env var on the Render static
site (the reader demo block is always shown, the admin block is flag-gated per
ADR-233), and the preview demo admin account must be seeded/updated with
`--enable-admin` (or its D1 enable path) so `disabled_at` is NULL — otherwise
`POST /api/demo/admin-login` fail-closes with `DEMO_DISABLED` while the reader
endpoint works.

Verify before declaring success: `curl -s https://do-epub-studio.onrender.com/api/health`
must return the health JSON envelope (never HTML — incident #1014), and the
standing post-merge demo login check must pass in a real browser.
