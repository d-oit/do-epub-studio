import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { SignedUrlSchema } from '@do-epub-studio/schema';
import type { Env } from '../lib/env';
import { queryFirst } from '../db/client';
import { verifySignedUrlExpiry, verifySignedUrlSignature } from '../storage/signed-url';
import {
  createRequestContext,
  logRequestEnd,
  withTraceHeaders,
  type RequestContext,
} from '../lib/observability';
import { NotFoundError, ForbiddenError } from '../lib/http-errors';

export const filesRouter = new Hono<{
  Bindings: Env;
  Variables: { requestContext?: RequestContext };
}>();

filesRouter.get('/:bookId/:remainder{.+}', zValidator('query', SignedUrlSchema), async (c) => {
  const bookId = c.req.param('bookId');
  const fileKey = c.req.param('remainder');
  const { expires, signature } = c.req.valid('query');

  if (!bookId || !fileKey) {
    throw new NotFoundError('File');
  }

  if (!verifySignedUrlExpiry(expires)) {
    throw new ForbiddenError('URL has expired');
  }

  const isValid = await verifySignedUrlSignature(c.env, bookId, fileKey, expires, signature);

  if (!isValid) {
    throw new ForbiddenError('Invalid signature');
  }

  const file = await queryFirst(
    c.env,
    `SELECT * FROM book_files WHERE book_id = ? AND storage_key = ? LIMIT 1`,
    [bookId, fileKey],
  );

  if (!file) {
    throw new NotFoundError('File');
  }

  const object = await c.env.BOOKS_BUCKET.get(fileKey);

  if (!object) {
    throw new NotFoundError('File');
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);

  const ctx = c.get('requestContext') ?? createRequestContext(c.req.raw);

  // Conditional download support (RFC 9110 §13.1.2): if the client's
  // If-None-Match validator matches the current object ETag, return 304
  // without the body. Auth (signed URL + DB lookup + R2 fetch) has ALREADY
  // run above, so a 304 cannot be used as an authorization oracle.
  const ifNoneMatch = c.req.header('if-none-match');
  if (ifNoneMatch && object.httpEtag) {
    const etagMatches = parseIfNoneMatch(ifNoneMatch, object.httpEtag);
    if (etagMatches) {
      logRequestEnd(ctx, 304, {
        route: '/files/:bookId/:remainder',
        assetType: object.httpMetadata?.contentType || 'unknown',
        fetchSource: 'r2',
        cacheStatus: 'HIT',
      });
      return withTraceHeaders(new Response(null, { status: 304, headers }), ctx);
    }
  }

  logRequestEnd(ctx, 200, {
    route: '/files/:bookId/:remainder',
    assetType: object.httpMetadata?.contentType || 'unknown',
    fetchSource: 'r2',
    cacheStatus: 'MISS', // R2 does not expose cache status directly on the object
  });

  return withTraceHeaders(
    new Response(object.body, {
      headers,
    }),
    ctx,
  );
});

/**
 * Parse an If-None-Match header value and check whether any candidate
 * matches the current ETag. Handles weak validators (W/), multiple
 * comma-separated candidates, and the wildcard (*). Per RFC 9110 §13.1.2,
 * weak comparison is used for If-None-Match.
 */
function parseIfNoneMatch(headerValue: string, currentEtag: string): boolean {
  const normalizedEtag = currentEtag.replace(/^W\//, '');
  const candidates = headerValue.split(',').map((s) => s.trim());

  for (const candidate of candidates) {
    if (candidate === '*') return true;
    const normalized = candidate.replace(/^W\//, '');
    if (normalized === normalizedEtag) return true;
  }
  return false;
}
