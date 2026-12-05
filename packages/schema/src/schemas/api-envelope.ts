import { z } from 'zod';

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
 * Envelope primitives live here; per-domain response schemas are grouped in
 * `api-access.ts`, `api-books.ts`, and `api-admin.ts`.
 */

/** Error payload carried by every non-success envelope. */
export const ApiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  traceId: z.string().optional(),
});

/** Failure envelope: `{ ok: false, error: { code, message, traceId? } }`. */
export const ApiErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  error: ApiErrorSchema.passthrough(),
});
/** Health reports its payload at the envelope top level (`service`), not under `data`. */
export const HealthResponseSchema = z
  .object({
    ok: z.literal(true),
    service: z.literal('do-epub-studio-worker'),
  })
  .passthrough();
/**
 * Wrap a data schema in the success envelope. Extra top-level keys are
 * allowed: several routes (e.g. GET /api/books/:bookId/annotation-interchange,
 * GET /api/admin/insights) legitimately emit sibling fields next to `data`.
 */
export function apiSuccessEnvelope<T extends z.ZodType>(dataSchema: T) {
  return z.object({ ok: z.literal(true), data: dataSchema }).passthrough();
}

/** `{ ok: true }` — actions with no payload. */
export const ApiActionSuccessEnvelopeSchema = z.object({ ok: z.literal(true) }).passthrough();

/** Pagination fields shared by list endpoints (catalog, books, notifications). */
export const PaginatedMetaSchema = z.object({
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  hasMore: z.boolean(),
});
