import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the cloudflare:workers module before importing RateLimiterDO.
// Only stub ctx.storage — do NOT define a `fetch` class field on DurableObject,
// which would shadow RateLimiterDO.prototype.fetch on every instance.
const mockStorage = new Map<string, unknown>();
let mockAlarm: number | null = null;

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx = {
      storage: {
        get: vi.fn((key: string) => Promise.resolve(mockStorage.get(key))),
        put: vi.fn((key: string, value: unknown) => {
          mockStorage.set(key, value);
          return Promise.resolve();
        }),
        delete: vi.fn((keys: string | string[]) => {
          if (Array.isArray(keys)) {
            let deleted = 0;
            for (const k of keys) {
              if (mockStorage.delete(k)) deleted += 1;
            }
            return Promise.resolve(deleted);
          }
          return Promise.resolve(mockStorage.delete(keys));
        }),
        deleteAll: vi.fn(() => {
          mockStorage.clear();
          return Promise.resolve();
        }),
        list: vi.fn((opts?: { prefix?: string }) => {
          const entries = new Map<string, unknown>();
          for (const [k, v] of mockStorage) {
            if (!opts?.prefix || k.startsWith(opts.prefix)) {
              entries.set(k, v);
            }
          }
          return Promise.resolve(entries);
        }),
        getAlarm: vi.fn(() => Promise.resolve(mockAlarm)),
        setAlarm: vi.fn((timestamp: number) => {
          mockAlarm = timestamp;
          return Promise.resolve();
        }),
      },
    };
  },
}));

// Import after mock is set up
const { RateLimiterDO } = await import('../lib/rate-limiter-do');

describe('RateLimiterDO', () => {
  let doInstance: InstanceType<typeof RateLimiterDO>;

  beforeEach(() => {
    mockStorage.clear();
    mockAlarm = null;
    vi.clearAllMocks();
    // Create instance with minimal DurableObjectState stub
    doInstance = new (
      RateLimiterDO as unknown as new (...args: unknown[]) => InstanceType<typeof RateLimiterDO>
    )(
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- minimal stub
      { id: 'test-id', storage: null, blockConcurrencyWhile: vi.fn() } as never,
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- minimal stub
      {} as never,
    );
  });

  describe('fetch - /check', () => {
    it('allows first request and sets entry', async () => {
      const req = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=5&windowMs=60000');
      const res = await doInstance.fetch(req);
      const data: { allowed: boolean; remaining: number } = await res.json();
      expect(data.allowed).toBe(true);
      expect(data.remaining).toBe(4);
    });

    it('blocks after maxRequests exceeded', async () => {
      // Make 5 requests to exhaust limit
      for (let i = 0; i < 5; i++) {
        const req = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=5&windowMs=60000');
        await doInstance.fetch(req);
      }
      // 6th request should be blocked
      const req = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=5&windowMs=60000');
      const res = await doInstance.fetch(req);
      const data: { allowed: boolean; remaining: number } = await res.json();
      expect(data.allowed).toBe(false);
      expect(data.remaining).toBe(0);
    });

    it('resets after window expires', async () => {
      // Make request with 1ms window
      const req = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=1&windowMs=1');
      await doInstance.fetch(req);

      // Wait for window to expire
      await new Promise((r) => setTimeout(r, 10));

      // Should be allowed again
      const res = await doInstance.fetch(req);
      const data: { allowed: boolean } = await res.json();
      expect(data.allowed).toBe(true);
    });

    it('tracks different keys independently', async () => {
      const req1 = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=1&windowMs=60000');
      const req2 = new Request('http://localhost/check/ip/5.6.7.8?maxRequests=1&windowMs=60000');

      await doInstance.fetch(req1);
      const res = await doInstance.fetch(req2);
      const data: { allowed: boolean } = await res.json();
      expect(data.allowed).toBe(true); // Different IP, still allowed
    });
  });

  describe('fetch - /reset', () => {
    it('resets specific namespace', async () => {
      // Add some entries
      const req = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=5&windowMs=60000');
      await doInstance.fetch(req);

      // Reset
      const resetReq = new Request('http://localhost/reset/ip', { method: 'POST' });
      const res = await doInstance.fetch(resetReq);
      expect(res.status).toBe(204);

      // Should be fresh now
      const checkRes = await doInstance.fetch(req);
      const data: { remaining: number } = await checkRes.json();
      expect(data.remaining).toBe(4); // Back to maxRequests - 1
    });

    it('resets all when namespace is empty', async () => {
      const req = new Request('http://localhost/check/ip/1.2.3.4?maxRequests=5&windowMs=60000');
      await doInstance.fetch(req);

      const resetReq = new Request('http://localhost/reset/', { method: 'POST' });
      const res = await doInstance.fetch(resetReq);
      expect(res.status).toBe(204);
    });
  });

  describe('fetch - DELETE /key', () => {
    it('deletes a specific key and returns 204', async () => {
      // Write an entry via /check (consumes one slot: remaining goes to 4)
      const checkReq = new Request(
        'http://localhost/check/auth_failures/user%40example.com?maxRequests=5&windowMs=900000',
      );
      const firstRes = await doInstance.fetch(checkReq);
      const first: { remaining: number } = await firstRes.json();
      expect(first.remaining).toBe(4); // consumed 1 of 5

      // Delete the key
      const delReq = new Request('http://localhost/key/auth_failures/user%40example.com', {
        method: 'DELETE',
      });
      const delRes = await doInstance.fetch(delReq);
      expect(delRes.status).toBe(204);

      // After delete the entry is gone; next check starts a fresh window (remaining = 4)
      const afterRes = await doInstance.fetch(
        new Request(
          'http://localhost/check/auth_failures/user%40example.com?maxRequests=5&windowMs=900000',
        ),
      );
      const after: { remaining: number } = await afterRes.json();
      expect(after.remaining).toBe(4); // fresh window: maxRequests - 1
    });

    it('returns 204 even when key does not exist', async () => {
      const delReq = new Request('http://localhost/key/auth_lockout/nobody%40example.com', {
        method: 'DELETE',
      });
      const res = await doInstance.fetch(delReq);
      expect(res.status).toBe(204);
    });

    it('returns 400 when namespace or key is missing', async () => {
      const res = await doInstance.fetch(
        new Request('http://localhost/key/only-namespace', { method: 'DELETE' }),
      );
      expect(res.status).toBe(400);
    });
  });

  describe('fetch - 404 & invalid params', () => {
    it('returns 404 for unknown paths', async () => {
      const req = new Request('http://localhost/unknown');
      const res = await doInstance.fetch(req);
      expect(res.status).toBe(404);
    });

    it('returns 400 for empty namespace or key segment on DELETE /key', async () => {
      const resEmptyKey = await doInstance.fetch(
        new Request('http://localhost/key/ns/', { method: 'DELETE' }),
      );
      expect(resEmptyKey.status).toBe(400);

      const resEmptyNs = await doInstance.fetch(
        new Request('http://localhost/key//key', { method: 'DELETE' }),
      );
      expect(resEmptyNs.status).toBe(400);
    });

    it('falls back safely when maxRequests or windowMs are NaN, fractional <1, zero, or negative', async () => {
      const req = new Request('http://localhost/check/ip/9.9.9.9?maxRequests=abc&windowMs=-500');
      const res = await doInstance.fetch(req);
      expect(res.status).toBe(200);
      const data: { allowed: boolean; remaining: number; resetAt: number } = await res.json();
      expect(data.allowed).toBe(true);
      expect(data.remaining).toBe(99); // default 100 - 1
      expect(Number.isFinite(data.resetAt)).toBe(true);
      expect(data.resetAt).toBeGreaterThan(Date.now());
      expect(mockAlarm).toBe(data.resetAt);

      const fracReq = new Request('http://localhost/check/ip/8.8.8.8?maxRequests=0.5&windowMs=0.5');
      const fracRes = await doInstance.fetch(fracReq);
      const fracData: { allowed: boolean; remaining: number; resetAt: number } =
        await fracRes.json();
      expect(fracData.allowed).toBe(true);
      expect(fracData.remaining).toBe(99);
      expect(fracData.resetAt).toBeGreaterThan(Date.now() + 1_000);
    });
  });

  describe('alarm', () => {
    it('deletes expired entries and reschedules alarm for earliest remaining entry', async () => {
      const now = Date.now();
      mockStorage.set('ip:expired', { count: 2, resetAt: now - 1_000 });
      mockStorage.set('ip:active-later', { count: 1, resetAt: now + 60_000 });
      mockStorage.set('ip:active-sooner', { count: 1, resetAt: now + 10_000 });

      await doInstance.alarm();

      expect(mockStorage.has('ip:expired')).toBe(false);
      expect(mockStorage.has('ip:active-sooner')).toBe(true);
      expect(mockStorage.has('ip:active-later')).toBe(true);
      expect(mockAlarm).toBe(now + 10_000);
    });

    it('does not set a new alarm when all entries expired', async () => {
      const now = Date.now();
      mockStorage.set('ip:expired-only', { count: 1, resetAt: now - 500 });

      await doInstance.alarm();

      expect(mockStorage.size).toBe(0);
      expect(mockAlarm).toBeNull();
    });
  });
});
