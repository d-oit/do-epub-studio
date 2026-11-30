# Telemetry Retention Runbook

**Ownership:** Platform / observability
**Scope:** `telemetry_events` table in the Worker's D1 database
**Policy:** 90-day retention (default)

## Context

The Worker persists scrubbed client telemetry events to the
`telemetry_events` table (see `apps/worker/src/routes/telemetry.ts`,
`persistTelemetry`). Each row carries a `received_at` UTC timestamp used
for retention. Events are used for correlated client–server traces and
admin audit views.

## Retention policy

- **Window:** keep events for **90 days** from `received_at`.
- **Why:** events are diagnostic; they are not transactional records and
  do not need to outlive a quarter. Keeping them any longer grows D1
  storage cost against no defined operational need.
- **Exclusion:** do not delete more aggressively than 90 days without a
  privacy review — the table is the audit trail for client telemetry.

## Cleanup job

> **Activation status (2026-11-30, `#1542`):** Automated standalone Worker
> deployment is wired in `.github/workflows/worker-deploy.yml` (runs on every
> published GitHub Release and on manual `workflow_dispatch` for `preview` or
> `production` with optional `dry_run`). Production cron enforcement and
> `EPUB_VALIDATION_QUEUE` consumption activate as soon as an operator configures
> the protected `production` environment secrets below and triggers the first
> live Worker deploy; until a live firing is confirmed in `wrangler tail`, the
> manual SQL path below remains the fallback operational control (ADR-310 §5).

D1 has no built-in TTL, so the Worker owns the cleanup:

- **Implementation:** `apps/worker/src/lib/telemetry-retention.ts` —
  `deleteEventsOlderThan` deletes in bounded batches (`TELEMETRY_RETENTION_BATCH_SIZE`
  = 500 rows per statement) until a pass removes nothing, with
  `TELEMETRY_RETENTION_MAX_BATCHES` as a safety valve. The stateful D1 client is
  instrumented, so a `TelemetryRetentionResult` is also visible in the D1 query
  view when debugging.
- **Trigger:** `apps/worker/wrangler.jsonc` → `triggers.crons = ["0 3 * * 0"]`
  (weekly, Sun 03:00 UTC), dispatched to the Worker entry's `scheduled`
  handler, which calls `runTelemetryRetention` under `ctx.waitUntil`.
- **Cadence and policy are unchanged** by A8/GOAP-310: 90 days, weekly.

A failed cleanup never fails the scheduled event — it logs
`telemetry.retention.failed` with the reason and leaves the rows for the next
run (`telemetry.retention.completed` carries `deleted`, `batches`, `cutoff` and
`exhausted`).

### Activating the cron & queue owner

#### Required GitHub Actions secrets & environments

Configure protected GitHub Environments (`production` and `preview`) with:

- `CLOUDFLARE_ACCOUNT_ID` — target Cloudflare account ID.
- `CLOUDFLARE_API_TOKEN` — scoped API token with:
  - **Workers Scripts: Edit** (deploy Worker and read `/workers/scripts/{script}/schedules`)
  - **D1: Read**, **R2: Read**, **Workers KV Storage: Read** (`pnpm preflight:worker`)
  - **Queues: Edit** (bind `EPUB_VALIDATION_QUEUE` producer/consumer and verify queues + DLQs)
- Optional repository/environment variables: `WORKER_PRODUCTION_URL` / `WORKER_PREVIEW_URL` (override auto-detected `*.workers.dev` URL for `/api/health` probing).

#### Deployment & verification procedure

1. Run `.github/workflows/worker-deploy.yml` (automatically runs on GitHub
   Release `published`, or trigger manually via `workflow_dispatch` with
   `environment=production`, first with `dry_run=true` and then `dry_run=false`).
   The workflow executes:
   - `pnpm preflight:worker` — fail-closed check of all D1, R2, KV, Queue, and
     DLQ resources plus ADR-1014 production-vs-preview binding isolation.
   - `wrangler deploy --config wrangler.jsonc --env=""` (production) or `--env preview`.
   - `pnpm smoke:worker -- --env production --worker-url <url> --retries 6` —
     verifies `GET /api/health` (`200 {"ok":true}`), live cron schedule
     registration (`0 3 * * 0` via `/workers/scripts/do-epub-studio-worker/schedules`),
     and active `EPUB_VALIDATION_QUEUE` consumer attachment + DLQ existence.
2. Confirm one scheduled firing in `wrangler tail do-epub-studio-worker` for
   `telemetry.retention.completed`, then verify the D1 row watermark below.

A Pages-side scheduled alternative does not exist — Pages Functions have no
scheduled events or queue consumers.

### Queue dead-letter monitoring (`EPUB_VALIDATION_QUEUE`)

`apps/worker` also consumes `do-epub-studio-epub-validation` (production) and
`do-epub-studio-epub-validation-preview` (preview), with `max_retries = 5` and
dead-letter queues `do-epub-studio-epub-validation-dlq` /
`do-epub-studio-epub-validation-preview-dlq`:

1. Inspect backlog and dead-letter depth via Cloudflare Dashboard → **Queues**
   or `pnpm exec wrangler queues info do-epub-studio-epub-validation-dlq`.
2. Any non-zero DLQ depth indicates messages that exhausted 5 retries (e.g.,
   malformed `EpubValidationMessage` payload or persistent `EPUBCHECK_RUNNER`
   503/504 outage). Check `wrangler tail do-epub-studio-worker` for
   `epub.validation.queue.*` logs and confirm `EPUBCHECK_RUNNER_URL` health.
3. After resolving the upstream cause, re-trigger validation for affected
   revisions via the admin/author re-validate endpoint rather than blind replay
   of stale DLQ payloads.

## Manual cleanup (one-off)

```sql
-- `datetime()` on both sides: ingest writes ISO-8601 (`2026-07-04T12:00:00.000Z`)
-- while `datetime()` produces `2026-07-04 12:00:00`, and 'T' sorts after ' ' —
-- a raw string comparison therefore retains expired rows whose date equals the
-- cutoff date. Measured on an isolated table: raw comparison matched 0 rows,
-- the normalized form matched the expired one.
DELETE FROM telemetry_events WHERE datetime(received_at) < datetime('now', '-90 days');
```

Run via the D1 CLI (`wrangler d1 execute`, `--local` or `--remote`) against the target database.

## Verification

After a cleanup run, confirm volume and watermark:

```sql
SELECT COUNT(*) AS remaining,
       MAX(received_at) AS newest,
       MIN(received_at) AS oldest
FROM telemetry_events;
```

The newest row should be ≥ the newest event at the run start minus the
window; `oldest` should be within 90 days of "now".

## On-call notes

- If the table grows unexpectedly, check for a client sending a high
  event rate (look at `count(*) group by trace_id`) before widening the
  window.
- Retention cleanup is fire-and-forget; failures are logged in the
  Worker's structured logs and do not affect request handling.
