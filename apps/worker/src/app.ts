import { Hono } from 'hono';
import { isAppError, toApiError, ValidationError } from '@do-epub-studio/shared';
import type { Env } from './lib/env';
import { logAppError, type RequestContext } from './lib/observability';
import { observabilityMiddleware } from './middleware/observability';
import { securityHeadersMiddleware } from './middleware/security-headers';
import { corsMiddleware } from './middleware/cors';
import { applyRateLimit, addRateLimitHeaders } from './middleware/rate-limit';
import { bodySizeLimit } from './middleware/body-size-limit';
import {
  healthRouter,
  accessRouter,
  invitationsRouter,
  booksRouter,
  catalogRouter,
  readerStateRouter,
  commentsRouter,
  feedbackRouter,
  creatorRouter,
  filesRouter,
  adminRouter,
  securityRouter,
  telemetryRouter,
  notificationsRouter,
  searchRouter,
  exportRouter,
  demoRouter,
  authorRouter,
  authorAssetsRouter,
  authorRoundTripRouter,
  collectionsRouter,
} from './routes';
import { validationErrorFormatter } from './middleware/validation';
import { apiError } from './lib/api-error';
import { contractEnforcement } from './middleware/contract';
export const app = new Hono<{ Bindings: Env; Variables: { requestContext: RequestContext } }>();

app.use('*', observabilityMiddleware);
app.use('*', corsMiddleware);
app.use('*', securityHeadersMiddleware);

// Security: Guard against ReDoS by limiting path length.
// Runs after observability so the 414 response carries a traceId.
app.use('*', async (c, next) => {
  if (c.req.path.length > 2048) {
    const ctx = c.get('requestContext');
    return c.json(
      { ok: false, error: { code: 'URI_TOO_LONG', message: 'URI too long', traceId: ctx.traceId } },
      414,
    );
  }
  await next();
});

// Body size limit — rejects payloads > 1 MiB (upload route is exempt).
app.use('*', bodySizeLimit());

// Rate Limiting
app.use('*', async (c, next) => {
  const { response: rateLimitResponse, metadata } = await applyRateLimit(
    c.req.raw,
    c.env,
    c.get('requestContext').traceId,
  );
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  await next();

  if (metadata) {
    addRateLimitHeaders(c.res, metadata);
  }
});

// OPTIONS handler for CORS
app.options('*', (_c) => {
  return new Response(null, { status: 204 });
});

// Reformat zValidator error responses to match app standard format
app.use('*', contractEnforcement);
app.use('*', validationErrorFormatter);
app.route('/api', healthRouter);
app.route('/api/access', accessRouter);
app.route('/api', invitationsRouter);
app.route('/api/books', booksRouter);
app.route('/api/catalog', catalogRouter);
app.route('/api/books', readerStateRouter);
app.route('/api', commentsRouter);
app.route('/api', feedbackRouter);
app.route('/api', creatorRouter);
app.route('/api/files', filesRouter);
app.route('/api/admin', adminRouter);
app.route('/api', securityRouter);
app.route('/api', telemetryRouter);
app.route('/api', notificationsRouter);
app.route('/api', searchRouter);
app.route('/api/demo', demoRouter);
app.route('/api', exportRouter);
app.route('/api/author', authorRouter);
app.route('/api/collections', collectionsRouter);
app.route('/api/author', authorAssetsRouter);
app.route('/api/author', authorRoundTripRouter);

// Unknown paths return the standard JSON error envelope (with traceId) instead
// of Hono's plain-text fallback, so every API response is machine-readable.
app.notFound((c) => apiError(c, 404, 'NOT_FOUND', 'Route not found'));

app.onError((err, c) => {
  const ctx = c.get('requestContext');
  const apiError = toApiError(err, ctx.traceId);
  const status = isAppError(err) ? err.statusCode : 500;
  const details =
    err instanceof ValidationError && err.issues?.length ? { details: err.issues } : {};
  // Unexpected failures are otherwise reported only as a generic 500 with a
  // trace id, leaving nothing in the logs to diagnose (see the catalog cache-key
  // regression: the response carried a traceId while the worker logged nothing).
  if (status >= 500) {
    logAppError(
      'request.unhandled_error',
      err,
      { method: c.req.method, path: c.req.path, status },
      { traceId: ctx.traceId, spanId: ctx.spanId },
    );
  }
  return c.json(
    { ok: false, error: { ...apiError, ...details }, status } as never,
    status as 400 | 401 | 403 | 404 | 409 | 413 | 423 | 429 | 500 | 504,
  );
});
