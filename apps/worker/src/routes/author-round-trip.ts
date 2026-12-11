import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import { authorAuth } from '../middleware/auth';
import { handleImportEpub } from './author-import-epub';
import { handleApplyFeedback, handleApplyFeedbackPreview } from './author-apply-feedback';
import { ApplyFeedbackBodySchema, ImportEpubBodySchema } from './author-round-trip-schemas';

/**
 * Round-trip endpoints (issue #1544 Part B): the author imports a published
 * EPUB back into the manuscript draft and applies creator feedback to it.
 * All routes are book-scoped by `authorAuth` (admin session or author grant
 * for the exact book), matching the other author routes (which use the
 * `:id` param name).
 */
export const authorRoundTripRouter = new Hono<{
  Bindings: Env;
  Variables: { authorUser: { email: string; id: string; role: string } };
}>();

authorRoundTripRouter.post(
  '/books/:id/import-epub',
  authorAuth,
  zValidator('json', ImportEpubBodySchema),
  (c) => handleImportEpub(c, c.req.valid('json')),
);

authorRoundTripRouter.post(
  '/books/:id/apply-feedback/preview',
  authorAuth,
  zValidator('json', ApplyFeedbackBodySchema),
  (c) => handleApplyFeedbackPreview(c, c.req.valid('json')),
);

authorRoundTripRouter.post(
  '/books/:id/apply-feedback',
  authorAuth,
  zValidator('json', ApplyFeedbackBodySchema),
  (c) => handleApplyFeedback(c, c.req.valid('json')),
);
