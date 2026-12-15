import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context, Next } from 'hono';

vi.mock('hono/route', () => ({
  routePath: vi.fn(() => '/api/books/:bookId'),
}));

vi.mock('../lib/observability', () => ({
  createRequestContext: vi.fn((req: Request) => ({
    traceId: 'trace-123',
    spanId: 'span-456',
    startedAt: Date.now(),
    method: req.method,
    path: new URL(req.url).pathname,
  })),
  logRequestStart: vi.fn(),
  logRequestEnd: vi.fn(),
  logRequestError: vi.fn(),
  withTraceHeaders: vi.fn((_res, _ctx) => {
    // Simulate header setting
    return _res;
  }),
}));

import { routePath } from 'hono/route';
import { observabilityMiddleware } from '../middleware/observability';
import {
  createRequestContext,
  logRequestStart,
  logRequestEnd,
  logRequestError,
  withTraceHeaders,
} from '../lib/observability';

function makeContext(overrides: Record<string, unknown> = {}) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const res = new Response('ok', { status: 200 });
  const store = new Map<string, unknown>();
  return {
    req: {
      raw: new Request('https://test.example.com/api/books/123', { headers }),
    },
    res,
    json: vi.fn((_body: unknown, status = 200) => {
      return new Response(JSON.stringify(_body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
    next: vi.fn().mockResolvedValue(undefined),
    set: vi.fn((key: string, value: unknown) => {
      store.set(key, value);
    }),
    get: vi.fn((key: string) => store.get(key)),
    ...overrides,
  };
}

describe('observabilityMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls createRequestContext and logRequestStart', async () => {
    const ctx = makeContext();
    await observabilityMiddleware(ctx as unknown as Context, ctx.next as Next);

    expect(createRequestContext).toHaveBeenCalledWith(ctx.req.raw);
    expect(logRequestStart).toHaveBeenCalled();
  });

  it('calls next() and logs the matched route template on success', async () => {
    const ctx = makeContext();
    await observabilityMiddleware(ctx as unknown as Context, ctx.next as Next);

    expect(ctx.next).toHaveBeenCalled();
    expect(routePath).toHaveBeenCalledWith(ctx, -1);
    expect(logRequestEnd).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: 'trace-123' }),
      200,
      { route: '/api/books/:bookId' },
    );
  });

  it('sets trace headers on successful response', async () => {
    const ctx = makeContext();
    await observabilityMiddleware(ctx as unknown as Context, ctx.next as Next);

    expect(withTraceHeaders).toHaveBeenCalledWith(
      ctx.res,
      expect.objectContaining({ traceId: 'trace-123' }),
    );
  });

  it('catches errors and returns 500 JSON response', async () => {
    const error = new Error('something broke');
    const next = vi.fn().mockRejectedValue(error);
    const ctx = makeContext({ next });

    const result = await observabilityMiddleware(ctx as unknown as Context, next as Next);

    expect(logRequestError).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: 'trace-123' }),
      error,
    );
    expect(result).toBeInstanceOf(Response);
  });

  it('logs the matched route template with 500 status on error', async () => {
    const next = vi.fn().mockRejectedValue(new Error('fail'));
    const ctx = makeContext({ next });

    await observabilityMiddleware(ctx as unknown as Context, next as Next);

    expect(logRequestEnd).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: 'trace-123' }),
      500,
      { route: '/api/books/:bookId' },
    );
  });

  it('returns trace headers on error response', async () => {
    const next = vi.fn().mockRejectedValue(new Error('fail'));
    const ctx = makeContext({ next });

    await observabilityMiddleware(ctx as unknown as Context, next as Next);

    expect(withTraceHeaders).toHaveBeenLastCalledWith(
      expect.any(Response),
      expect.objectContaining({ traceId: 'trace-123' }),
    );
  });

  it('error response body contains traceId', async () => {
    const next = vi.fn().mockRejectedValue(new Error('fail'));
    const ctx = makeContext({ next });

    const result = await observabilityMiddleware(ctx as unknown as Context, next as Next);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const body = await result!.json();

    expect(body).toMatchObject({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        traceId: 'trace-123',
      },
    });
  });
});
