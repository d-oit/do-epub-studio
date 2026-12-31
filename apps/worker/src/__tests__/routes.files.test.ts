import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeEnv, mockQueryFirst } from './fixtures';
import { app } from '../app';

describe('Files Routes', () => {
  const env = makeEnv();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeFileUrlRequest(
    bookId: string,
    remainder: string,
    expires: string,
    signature: string,
  ): Request {
    return new Request(
      `http://localhost/api/files/${bookId}/${remainder}?expires=${expires}&signature=${signature}`,
    );
  }

  describe('GET /api/files/:bookId/:remainder', () => {
    it('returns 403 when signature is invalid (mocked)', async () => {
      const { verifySignedUrlSignature } = await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(false);

      const res = await app.fetch(makeFileUrlRequest('book-1', 'key', '9999999999', 'sig'), env);
      expect(res.status).toBe(403);
    });

    it('returns 404 when file not found in DB', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      mockQueryFirst.mockResolvedValue(null);
      const res = await app.fetch(makeFileUrlRequest('book-1', 'key', '9999999999', 'sig'), env);
      expect(res.status).toBe(404);
    });

    it('returns file body with correct headers when valid', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockBody = new ReadableStream();
      const mockObject = {
        body: mockBody,
        httpEtag: 'etag',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const res = await app.fetch(makeFileUrlRequest('book-1', 'key', '9999999999', 'sig'), env);

      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/epub+zip');
      expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    });

    // Lock the SE2 carve-out from apps/worker/src/middleware/security-headers.ts:
    // /api/files/* responses use minimalSecurityHeaders (NOT the global
    // securityHeaders), so the new strict `style-src 'self'` does NOT reach
    // EPUB chapter responses. A regression here would break EPUB rendering.
    // (Plan 122 § Compatibility constraints.)
    it('uses the EPUB carve-out CSP, not the global Worker CSP', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockBody = new ReadableStream();
      const mockObject = {
        body: mockBody,
        httpEtag: 'etag',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const res = await app.fetch(makeFileUrlRequest('book-1', 'key', '9999999999', 'sig'), env);
      const csp = res.headers.get('Content-Security-Policy') ?? '';
      expect(csp).toMatch(/default-src 'none'/);

      // The global securityHeaders['Content-Security-Policy'] contains
      // `script-src 'self'`; minimalSecurityHeaders does not. A regression
      // that drops the carve-out (or accidentally applies applySecurityHeaders
      // here) would introduce script-src into the EPUB response and break
      // the ADR-035 EPUB sandbox contract.
      expect(csp).not.toMatch(/script-src 'self'/);
    });

    it('returns 304 when If-None-Match matches the current ETag', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '"abc123"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(304);
      expect(res.headers.get('etag')).toBe('"abc123"');
      // 304 must not include a body.
      expect(await res.text()).toBe('');
    });

    it('returns 304 for weak validator match (W/ prefix)', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': 'W/"abc123"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(304);
    });

    it('returns 304 for wildcard If-None-Match (*)', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '*' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(304);
    });

    it('returns 304 when any of multiple If-None-Match candidates matches', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '"old-etag", "abc123", "another"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(304);
    });

    it('cancels the R2 object body stream when returning 304', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockBody = new ReadableStream();
      const cancelSpy = vi.spyOn(mockBody, 'cancel');
      const mockObject = {
        body: mockBody,
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '"abc123"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(304);
      // The 304 response has no body, so the unconsumed R2 stream must be
      // cancelled explicitly to release the underlying storage connection.
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('does not cancel the R2 body stream on the 200 path (body is streamed)', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockBody = new ReadableStream();
      const cancelSpy = vi.spyOn(mockBody, 'cancel');
      const mockObject = {
        body: mockBody,
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const res = await app.fetch(makeFileUrlRequest('book-1', 'key', '9999999999', 'sig'), env);

      expect(res.status).toBe(200);
      // The 200 path hands the stream to the Response instead of cancelling it.
      expect(cancelSpy).not.toHaveBeenCalled();
      expect(res.body).toBe(mockBody);
    });

    it('returns 304 when an entity-tag opaque value contains a comma inside quotes', async () => {
      // RFC 9110 §5.6.1.3: etagc includes 0x2C, so "foo,bar" is a single
      // entity-tag. Splitting the header on every comma corrupts the tag
      // and misses the match (200 instead of 304).
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"foo,bar"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '"other", "foo,bar"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(304);
      expect(res.headers.get('etag')).toBe('"foo,bar"');
    });

    it('returns 200 when a comma-containing tag does not match the current ETag', async () => {
      // False-positive guard: "foo,bar" is one tag and must NOT match an
      // etag of "bar" (nor any fragment produced by splitting on the comma).
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"bar"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '"foo,bar"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(200);
    });

    it('returns 200 with body when If-None-Match does not match', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(true);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      const mockObject = {
        body: new ReadableStream(),
        httpEtag: '"abc123"',
        writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/epub+zip'),
      };

      mockQueryFirst.mockResolvedValue({ id: '1', storage_key: 'key' });
      vi.spyOn(env.BOOKS_BUCKET, 'get').mockResolvedValue(mockObject as unknown as R2ObjectBody);

      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=sig',
        { headers: { 'If-None-Match': '"different-etag"' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(200);
      expect(res.headers.get('etag')).toBe('"abc123"');
    });

    it('returns 403 before evaluating If-None-Match when signature is invalid', async () => {
      const { verifySignedUrlSignature, verifySignedUrlExpiry } =
        await import('../storage/signed-url');
      vi.mocked(verifySignedUrlSignature).mockResolvedValue(false);
      vi.mocked(verifySignedUrlExpiry).mockReturnValue(true);

      // Even with a matching If-None-Match, auth must fail first.
      const req = new Request(
        'http://localhost/api/files/book-1/key?expires=9999999999&signature=bad',
        { headers: { 'If-None-Match': '*' } },
      );
      const res = await app.fetch(req, env);

      expect(res.status).toBe(403);
    });
  });
});
