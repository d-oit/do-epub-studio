/**
 * Canonical API wire contracts shared by the Worker route registry and the
 * client parsing layer (issue #1489 — production API contract enforcement).
 *
 * Every public Worker route returns one of two envelope shapes:
 *
 * - success: `{ ok: true, data: ... }` (extra top-level keys such as
 *   `updatedAt` / `pagination` are permitted; do not `.strict()` the envelope)
 * - failure: `{ ok: false, error: { code, message, traceId? } }`
 *
 * These schemas are the source of truth for the contract snapshot generator
 * (`apps/worker/scripts/generate-api-contract.mjs`) and for the runtime
 * response-boundary middleware (`apps/worker/src/middleware/contract.ts`).
 *
 * The contracts are defined in sibling per-domain modules (envelope, catalog,
 * access, admin, reading, activity, notifications, revisions, validation-report,
 * insights-response); this file re-exports them so the package surface is
 * unchanged.
 */

export * from './envelope';
export * from './catalog';
export * from './access';
export * from './admin';
export * from './reading';
export * from './activity';
export * from './notifications';
export * from './revisions';
export * from './validation-report';
export * from './insights-response';
export * from './grant-responses';
