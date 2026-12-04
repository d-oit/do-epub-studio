/**
 * Canonical API wire contracts shared by the Worker route registry and the
 * client parsing layer (issue #1489 — production API contract enforcement).
 *
 * Envelope primitives live in `api-envelope.ts`; per-domain response
 * schemas are grouped in `api-access.ts`, `api-books.ts`, and
 * `api-admin.ts`. All are re-exported here so the public surface of this
 * module is unchanged.
 */
export * from './api-envelope';
export * from './api-access';
export * from './api-books';
export * from './api-admin';
