import type { MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import {
  createRequestContext,
  logRequestEnd,
  logRequestError,
  logRequestStart,
  withTraceHeaders,
} from '../lib/observability';

export const observabilityMiddleware: MiddlewareHandler = async (c, next) => {
  const context = createRequestContext(c.req.raw);
  c.set('requestContext', context);
  logRequestStart(context);

  try {
    await next();
    logRequestEnd(context, c.res.status, { route: routePath(c, -1) });
    withTraceHeaders(c.res, context);
  } catch (error) {
    logRequestError(context, error);
    logRequestEnd(context, 500, { route: routePath(c, -1) });
    const failure = c.json(
      {
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
          traceId: context.traceId,
        },
      },
      500,
    );
    return withTraceHeaders(failure, context);
  }
};
