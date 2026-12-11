import { describe, it, expect, vi } from 'vitest';
import { generateSignedUrl } from '../storage/signed-url';
import type { Env } from '../lib/env';

interface FakeR2Head {
  calls: number;
  result: R2Object | null;
  throw?: boolean;
}

function makeEnv(head: FakeR2Head): Env {
  return {
    BOOKS_BUCKET: {
      head: vi.fn().mockImplementation(() => {
        head.calls += 1;
        if (head.throw) return Promise.reject(new Error('r2-down'));
        return Promise.resolve(head.result);
      }),
    },
  } as unknown as Env;
}

const SIGNING_SECRET = 'a'.repeat(64);

describe('generateSignedUrl', () => {
  it('returns R2 head metadata when present', async () => {
    const head: FakeR2Head = {
      calls: 0,
      result: {
        size: 12345,
        httpMetadata: { contentType: 'application/pdf' },
      } as unknown as R2Object,
    };
    const env = makeEnv(head);
    env.SESSION_SIGNING_SECRET = SIGNING_SECRET;
    const res = await generateSignedUrl(env, 'book-1', 'file.pdf');
    expect(res?.fileSize).toBe(12345);
    expect(res?.mimeType).toBe('application/pdf');
    expect(head.calls).toBe(1);
  });

  it('returns null when R2 confirms that the object is missing', async () => {
    const head: FakeR2Head = { calls: 0, result: null };
    const env = makeEnv(head);
    env.SESSION_SIGNING_SECRET = SIGNING_SECRET;

    await expect(generateSignedUrl(env, 'book-1', 'missing.epub')).resolves.toBeNull();
    expect(head.calls).toBe(1);
  });

  it('fails closed when the R2 head request fails', async () => {
    const head: FakeR2Head = { calls: 0, result: null, throw: true };
    const env = makeEnv(head);
    env.SESSION_SIGNING_SECRET = SIGNING_SECRET;

    await expect(generateSignedUrl(env, 'book-1', 'file.epub')).rejects.toThrow('r2-down');
  });

  it('rechecks R2 on each request so deleted objects are not served from stale metadata', async () => {
    const head: FakeR2Head = {
      calls: 0,
      result: {
        size: 4242,
        httpMetadata: { contentType: 'image/png' },
      } as unknown as R2Object,
    };
    const env = makeEnv(head);
    env.SESSION_SIGNING_SECRET = SIGNING_SECRET;

    const first = await generateSignedUrl(env, 'book-2', 'cover.png');
    expect(first?.fileSize).toBe(4242);
    head.result = null;
    await expect(generateSignedUrl(env, 'book-2', 'cover.png')).resolves.toBeNull();
    expect(head.calls).toBe(2);
  });

  it('returns a valid signed URL with expires + signature params', async () => {
    const head: FakeR2Head = {
      calls: 0,
      result: {
        size: 123,
        httpMetadata: { contentType: 'application/epub+zip' },
      } as unknown as R2Object,
    };
    const env = makeEnv(head);
    env.SESSION_SIGNING_SECRET = SIGNING_SECRET;
    env.APP_BASE_URL = 'https://example.com';
    const res = await generateSignedUrl(env, 'book-3', 'chapter.xhtml');
    expect(res?.url).toContain('/api/files/book-3/chapter.xhtml');
    expect(res?.url).toMatch(/expires=\d+/);
    expect(res?.url).toMatch(/signature=[0-9a-f]{64}/);
  });
});
