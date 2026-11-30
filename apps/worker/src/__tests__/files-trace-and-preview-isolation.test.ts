import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { RecoveryRequestSchema } from '@do-epub-studio/schema';
import type { Env } from '../lib/env';
import { createRequestContext, type RequestContext } from '../lib/observability';
import { bumpCacheVersion, getCacheVersion } from '../lib/edge-cache';

const queryFirstMock = vi.fn();
const verifyExpiryMock = vi.fn();
const verifySigMock = vi.fn();

vi.mock('../db/client', () => ({
  queryFirst: (...args: unknown[]) => queryFirstMock(...args),
}));

vi.mock('../storage/signed-url', () => ({
  verifySignedUrlExpiry: (...args: unknown[]) => verifyExpiryMock(...args),
  verifySignedUrlSignature: (...args: unknown[]) => verifySigMock(...args),
}));

import { filesRouter } from '../routes/files';

describe('filesRouter traceId continuity (#1532)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reuses middleware requestContext traceId instead of minting a new one', async () => {
    verifyExpiryMock.mockReturnValue(true);
    verifySigMock.mockResolvedValue(true);
    queryFirstMock.mockResolvedValue({ id: 'file-1', storage_key: 'books/b1/book.epub' });

    const app = new Hono<{ Bindings: Env; Variables: { requestContext: RequestContext } }>();
    let middlewareTraceId = '';
    app.use('*', async (c, next) => {
      const middlewareCtx = createRequestContext(c.req.raw);
      middlewareTraceId = middlewareCtx.traceId;
      c.set('requestContext', middlewareCtx);
      await next();
    });
    app.route('/api/files', filesRouter);

    const mockEnv = {
      BOOKS_BUCKET: {
        get: vi.fn().mockResolvedValue({
          body: 'epub-bytes',
          httpEtag: '"etag-1"',
          httpMetadata: { contentType: 'application/epub+zip' },
          writeHttpMetadata: (h: Headers) => h.set('content-type', 'application/epub+zip'),
        }),
      },
    } as unknown as Env;

    const res = await app.fetch(
      new Request(
        'http://localhost/api/files/b1/books/b1/book.epub?expires=9999999999&signature=sig',
      ),
      mockEnv,
    );

    expect(res.status).toBe(200);
    expect(middlewareTraceId).toBeTruthy();
    expect(res.headers.get('X-Trace-Id')).toBe(middlewareTraceId);
  });
});

describe('edge-cache & Wrangler preview isolation (#1532)', () => {
  it('scopes KV cache version keys by ENVIRONMENT so preview cannot invalidate production', async () => {
    const store = new Map<string, string>();
    const mockKv = {
      get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
      put: vi.fn((key: string, val: string) => {
        store.set(key, val);
        return Promise.resolve();
      }),
    } as unknown as KVNamespace;

    await bumpCacheVersion({ CACHE_KV: mockKv, ENVIRONMENT: 'production' });
    const prodBefore = await getCacheVersion({ CACHE_KV: mockKv, ENVIRONMENT: 'production' });

    await new Promise((r) => setTimeout(r, 5));
    await bumpCacheVersion({ CACHE_KV: mockKv, ENVIRONMENT: 'preview' });

    const prodAfter = await getCacheVersion({ CACHE_KV: mockKv, ENVIRONMENT: 'production' });
    const previewAfter = await getCacheVersion({ CACHE_KV: mockKv, ENVIRONMENT: 'preview' });

    expect(prodAfter).toBe(prodBefore);
    expect(previewAfter).not.toBe(prodAfter);
    expect(store.has('edge-cache:version:production')).toBe(true);
    expect(store.has('edge-cache:version:preview')).toBe(true);
  });

  it('declares isolated preview D1, R2, and ENVIRONMENT in apps/worker/wrangler.jsonc', () => {
    const raw = readFileSync(resolve(import.meta.dirname, '../../wrangler.jsonc'), 'utf8');
    // Strip line comments safely while keeping URLs intact
    const json = raw.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(json) as {
      d1_databases: Array<{ database_id: string; database_name: string }>;
      r2_buckets: Array<{ bucket_name: string }>;
      env?: {
        preview?: {
          vars?: { ENVIRONMENT?: string };
          d1_databases?: Array<{ database_id: string; database_name: string }>;
          r2_buckets?: Array<{ bucket_name: string }>;
        };
      };
    };

    const preview = parsed.env?.preview;
    expect(preview?.vars?.ENVIRONMENT).toBe('preview');
    expect(preview?.d1_databases?.[0]?.database_id).toBeTruthy();
    expect(preview?.d1_databases?.[0]?.database_id).not.toBe(parsed.d1_databases[0]?.database_id);
    expect(preview?.r2_buckets?.[0]?.bucket_name).toBeTruthy();
    expect(preview?.r2_buckets?.[0]?.bucket_name).not.toBe(parsed.r2_buckets[0]?.bucket_name);
  });

  it('RecoveryRequestSchema rejects injection characters in bookSlug while accepting valid slugs', () => {
    expect(
      RecoveryRequestSchema.safeParse({ bookSlug: 'my-book_01.epub', email: 'a@example.com' })
        .success,
    ).toBe(true);
    expect(
      RecoveryRequestSchema.safeParse({ bookSlug: 'x"><script>', email: 'a@example.com' }).success,
    ).toBe(false);
    expect(
      RecoveryRequestSchema.safeParse({ bookSlug: 'a&token=evil', email: 'a@example.com' }).success,
    ).toBe(false);
  });
});
