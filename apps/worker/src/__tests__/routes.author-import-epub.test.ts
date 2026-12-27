import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../lib/env';
import { buildEpubFromSpec, generatePng, xhtmlDoc } from '@do-epub-studio/testkit';
import {
  makeAuthContext,
  makeEnv,
  makePassThroughContext,
  mockLogAudit,
  mockQueryAll,
  mockQueryFirst,
  mockRequireAdminAuth,
  mockRequireAuth,
} from './fixtures';
import { app } from '../app';

function sampleArchive(): Uint8Array {
  const png = generatePng(7);
  return buildEpubFromSpec({
    version: '3.0',
    title: 'The Test Book',
    language: 'en',
    uniqueId: 'book1',
    includeNavDoc: true,
    chapters: [
      {
        href: 'chapters/intro.xhtml',
        title: 'Introduction',
        body: xhtmlDoc(
          '<h1>Introduction</h1><p>Welcome to the book.</p>' +
            '<img src="../assets/cover.png" alt="Cover" />',
          '<title>Intro Title</title>',
        ),
      },
      {
        href: 'chapters/gossip.xhtml',
        title: 'Gossip',
        body: xhtmlDoc('<h2>Gossip Heading</h2><p>Rumors are cheap.</p>'),
      },
    ],
    items: [
      {
        id: 'styles',
        href: 'styles/main.css',
        mediaType: 'text/css',
        data: new TextEncoder().encode('p { color: red; }'),
      },
    ],
    manifestExtras: [
      '    <item id="cover" href="assets/cover.png" media-type="image/png" properties="cover-image"/>',
    ],
    extraFiles: [{ name: 'OEBPS/assets/cover.png', data: png, method: 0 }],
  });
}

/** Copy a (possibly subarray) Uint8Array into an exact-length ArrayBuffer. */
function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

function makeR2Returning(archive: Uint8Array): Env['BOOKS_BUCKET'] {
  const base = makeEnv().BOOKS_BUCKET;
  const buffer = exactBuffer(archive);
  return {
    ...base,
    get: vi.fn().mockResolvedValue({
      size: archive.byteLength,
      arrayBuffer: () => Promise.resolve(buffer),
      httpEtag: '"etag"',
      writeHttpMetadata: () => {},
    }),
    put: vi.fn().mockResolvedValue(null),
  };
}

describe('POST /api/author/books/:bookId/import-epub', () => {
  let env: Env;
  const archive = sampleArchive();

  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryFirst.mockReset();
    mockQueryFirst.mockResolvedValue(null);
    mockQueryAll.mockReset();
    mockQueryAll.mockResolvedValue([]);
    mockRequireAuth.mockReset();
    env = makeEnv();
    env.BOOKS_BUCKET = makeR2Returning(archive);
    mockRequireAdminAuth.mockResolvedValue({
      ok: true,
      context: {
        userId: 'admin-user-1',
        email: 'author@example.com',
        globalRole: 'admin',
        token: 'valid-token',
      },
    });
  });

  const bookRow = { id: 'book-1', slug: 'book-one', title: 'Book One' };
  const fileRow = { id: 'file-1', storage_key: 'books/book-1/author-revisions/sha.epub' };
  const draftRow = {
    publication_json: JSON.stringify({
      title: 'Draft',
      creators: ['Ada'],
      language: 'en',
      chapters: [{ id: 'ch1', title: 'Chapter 1', order: 0, contentHtml: '<p>Draft</p>' }],
    }),
    draft_version: 1,
  };

  const post = (body: Record<string, unknown>, bucket = env.BOOKS_BUCKET) =>
    app.fetch(
      new Request('http://localhost/api/author/books/book-1/import-epub', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify(body),
      }),
      { ...env, BOOKS_BUCKET: bucket },
      makePassThroughContext(),
    );

  it('imports the published EPUB into a new draft revision', async () => {
    mockQueryFirst
      .mockResolvedValueOnce(bookRow) // book
      .mockResolvedValueOnce(draftRow) // current draft version
      .mockResolvedValueOnce(fileRow) // latest published file
      .mockResolvedValueOnce(null) // styles dedupe
      .mockResolvedValueOnce({ id: 'asset-css-0000-0000-0000-000000000001' }) // styles insert
      .mockResolvedValueOnce(null) // cover dedupe
      .mockResolvedValueOnce({ id: 'asset-cover-0000-0000-0000-000000000002' }) // cover insert
      .mockResolvedValueOnce({ draft_version: 2, updated_at: '2026-12-05T00:00:00Z' }); // CAS
    mockQueryAll.mockResolvedValueOnce([
      {
        feedback_id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
        chapter_id: 'ch1',
        kind: 'suggestion',
        applied_at: '2026-12-01T10:00:00Z',
      },
    ]);

    const res = await post({ expectedVersion: 1 });
    expect(res.status).toBe(200);
    const json = await res.json<{
      ok: boolean;
      data: {
        bookId: string;
        draftVersion: number;
        assetsCreated: number;
        assetsSkipped: number;
        chaptersImported: number;
        warnings: string[];
        publication: {
          title: string;
          coverImageAssetId: string | null;
          stylesheetAssetIds: string[];
          chapters: { id: string; contentHtml: string }[];
          feedbackProvenance: { feedbackId: string; chapterId: string; kind: string }[];
        };
      };
    }>();
    expect(json.ok).toBe(true);
    expect(json.data.bookId).toBe('book-1');
    expect(json.data.draftVersion).toBe(2);
    expect(json.data.assetsCreated).toBe(2);
    expect(json.data.assetsSkipped).toBe(0);
    expect(json.data.chaptersImported).toBe(2);
    expect(json.data.warnings).toEqual([]);
    expect(json.data.publication.feedbackProvenance).toEqual([
      {
        feedbackId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
        chapterId: 'ch1',
        kind: 'suggestion',
        appliedAt: '2026-12-01T10:00:00Z',
      },
    ]);
    expect(json.data.publication.title).toBe('The Test Book');
    const coverId = json.data.publication.coverImageAssetId;
    expect(coverId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(json.data.publication.stylesheetAssetIds).toHaveLength(1);
    expect(json.data.publication.stylesheetAssetIds[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const intro = json.data.publication.chapters.find((c) => c.id === 'ch1');
    expect(intro?.contentHtml).toContain(`src="asset:${coverId}"`);
    expect(intro?.contentHtml).not.toContain('../assets/cover.png');

    const casCall = mockQueryFirst.mock.calls.find(([, sql]) =>
      String(sql).includes('UPDATE book_manuscript_drafts'),
    );
    expect(casCall).toBeDefined();
    expect(String(casCall?.[1])).toContain('draft_version = ?');
    expect(casCall?.[2]).toEqual([
      expect.stringMatching(/asset:[0-9a-f-]{36}/),
      2,
      expect.any(String),
      'book-1',
      1,
    ]);
    expect(mockLogAudit).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ entityType: 'book', action: 'manuscript_imported' }),
      expect.anything(),
    );
  });

  it('returns 404 when the book has no published EPUB revision', async () => {
    mockQueryFirst
      .mockResolvedValueOnce(bookRow)
      .mockResolvedValueOnce(draftRow)
      .mockResolvedValueOnce(null); // no file row
    const res = await post({ expectedVersion: 1 });
    expect(res.status).toBe(404);
    const json = await res.json<{ error: { code: string } }>();
    expect(json.error.code).toBe('NOT_FOUND');
  });

  it('returns 404 when the book is missing', async () => {
    mockQueryFirst.mockResolvedValueOnce(null);
    const res = await post({ expectedVersion: 1 });
    expect(res.status).toBe(404);
  });

  it('returns 409 on a concurrent draft version conflict', async () => {
    mockQueryFirst
      .mockResolvedValueOnce(bookRow)
      .mockResolvedValueOnce(draftRow)
      .mockResolvedValueOnce(fileRow)
      .mockResolvedValueOnce(null) // styles dedupe
      .mockResolvedValueOnce({ id: 'asset-css-0000-0000-0000-000000000001' })
      .mockResolvedValueOnce(null) // cover dedupe
      .mockResolvedValueOnce({ id: 'asset-cover-0000-0000-0000-000000000002' })
      .mockResolvedValueOnce(null) // CAS misses
      .mockResolvedValueOnce(null) // cleanup first imported asset
      .mockResolvedValueOnce(null) // cleanup second imported asset
      .mockResolvedValueOnce({
        publication_json: JSON.stringify({
          title: 'Server Version',
          creators: ['Ada'],
          language: 'en',
          chapters: [{ id: 'ch1', title: 'Ch 1', order: 0, contentHtml: '<p>Old</p>' }],
        }),
        draft_version: 3,
      });
    const res = await post({ expectedVersion: 1 });
    expect(res.status).toBe(409);
    const json = await res.json<{
      ok: boolean;
      error: { code: string; currentVersion: number };
    }>();
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('CONCURRENCY_CONFLICT');
    expect(json.error.currentVersion).toBe(3);
  });

  it('reports only chapters truncated during preview import', async () => {
    const longParagraph = `<p>${randomBytes(400_000).toString('base64')}</p>`;
    const longArchive = buildEpubFromSpec({
      version: '3.0',
      title: 'Long Book',
      language: 'en',
      uniqueId: 'book-long',
      includeNavDoc: true,
      chapters: [
        {
          href: 'chapters/long.xhtml',
          title: 'Long',
          body: xhtmlDoc(longParagraph),
        },
        {
          href: 'chapters/short.xhtml',
          title: 'Short',
          body: xhtmlDoc('<h2>Short</h2><p>Small chapter.</p>'),
        },
      ],
    });
    env.BOOKS_BUCKET = makeR2Returning(longArchive);
    mockQueryFirst
      .mockResolvedValueOnce(bookRow)
      .mockResolvedValueOnce(draftRow)
      .mockResolvedValueOnce(fileRow);

    const res = await post({ expectedVersion: 1, previewOnly: true });
    expect(res.status).toBe(200);
    const json = await res.json<{
      data: { chaptersImported: number; truncatedChapters: string[] };
    }>();
    expect(json.data.chaptersImported).toBe(2);
    expect(json.data.truncatedChapters).toEqual(['ch1']);
    expect(mockLogAudit).not.toHaveBeenCalled();
  });

  it('returns a stable 422 archive code for a hostile archive', async () => {
    const garbage = new Uint8Array([1, 2, 3, 4, 5]);
    const bucket = makeR2Returning(garbage);
    mockQueryFirst
      .mockResolvedValueOnce(bookRow)
      .mockResolvedValueOnce(draftRow)
      .mockResolvedValueOnce(fileRow);
    const res = await post({ expectedVersion: 1 }, bucket);
    expect(res.status).toBe(422);
    const json = await res.json<{ error: { code: string } }>();
    expect(json.error.code).toBe('ARCHIVE_INVALID_ARCHIVE');
    expect(mockLogAudit).not.toHaveBeenCalled();
  });

  it('skips assets already owned by the book and reuses their ids', async () => {
    mockQueryFirst
      .mockResolvedValueOnce(bookRow)
      .mockResolvedValueOnce(draftRow)
      .mockResolvedValueOnce(fileRow)
      .mockResolvedValueOnce({ id: '550e8400-e29b-41d4-a716-446655440001' }) // styles dedupe hit
      .mockResolvedValueOnce(null) // cover dedupe
      .mockResolvedValueOnce({ id: 'asset-cover-0000-0000-0000-000000000002' })
      .mockResolvedValueOnce({ draft_version: 2, updated_at: '2026-12-05T00:00:00Z' });

    const res = await post({ expectedVersion: 1 });
    expect(res.status).toBe(200);
    const json = await res.json<{
      data: {
        assetsCreated: number;
        assetsSkipped: number;
        publication: { stylesheetAssetIds: string[] };
      };
    }>();
    expect(json.data.assetsCreated).toBe(1);
    const putSpy = vi.spyOn(env.BOOKS_BUCKET, 'put');
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(json.data.publication.stylesheetAssetIds).toEqual([
      '550e8400-e29b-41d4-a716-446655440001',
    ]);
  });

  it('denies an author session scoped to a different book', async () => {
    mockRequireAdminAuth.mockResolvedValueOnce({
      ok: false,
      status: 401,
      error: 'Invalid admin session',
    });
    const auth = makeAuthContext({ bookId: 'book-2' });
    auth.capabilities.canAuthor = true;
    mockRequireAuth.mockResolvedValueOnce(auth);

    const res = await app.fetch(
      new Request('http://localhost/api/author/books/book-1/import-epub', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer author-token' },
        body: JSON.stringify({ expectedVersion: 1 }),
      }),
      env,
      makePassThroughContext(),
    );
    expect(res.status).toBe(403);
    expect(mockQueryFirst).not.toHaveBeenCalled();
  });

  it('rejects a missing expectedVersion', async () => {
    const res = await post({});
    expect(res.status).toBe(400);
    expect(mockQueryFirst).not.toHaveBeenCalled();
  });
});
