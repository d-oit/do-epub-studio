import { z } from 'zod';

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
