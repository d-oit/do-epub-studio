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
      // A 304 carries no body, so release the R2 object stream explicitly:
      // an R2ObjectBody body that is neither consumed nor cancelled keeps
      // the underlying storage connection open.
      await object.body.cancel().catch(() => {
        // Ignore cancel errors — the 304 response discards the body either way.
      });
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

  for (const candidate of splitEntityTags(headerValue)) {
    if (candidate === '*') return true;
    const normalized = candidate.replace(/^W\//, '');
    if (normalized === normalizedEtag) return true;
  }
  return false;
}

/**
 * Split an If-None-Match header value into its candidate entity-tags.
 * A comma inside a quoted opaque value is legal (RFC 9110 §5.6.1.3:
 * etagc includes 0x2C), so splitting on every comma would corrupt tags
 * such as "foo,bar" and miss valid matches. Entity-tags cannot contain
 * DQUOTE or backslash escapes, so toggling on '"' is sufficient.
 */
function splitEntityTags(headerValue: string): string[] {
  const candidates: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const char of headerValue) {
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if (char === ',' && !inQuotes) {
      candidates.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  candidates.push(current);
  return candidates.map((s) => s.trim()).filter((s) => s.length > 0);
}
