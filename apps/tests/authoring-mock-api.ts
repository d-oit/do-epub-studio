import { Buffer } from 'node:buffer';
import { type Page, type Route } from '@playwright/test';
import type { AuthorAssetMetadata, AuthorPublication } from '@do-epub-studio/shared';

export const BOOK_ID = 'book-author-1';
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
  'base64',
);
export const CSS_BYTES = Buffer.from('p { color: #123456; text-align: justify; }', 'utf8');

const ASSET_UPLOAD_FIXTURES = new Map<string, Buffer>([
  ['diagram.png', PNG_BYTES],
  ['book.css', CSS_BYTES],
]);

export interface AuthoringMock {
  getAssetId: (name: string) => string | undefined;
  getPublishedPublication: () => AuthorPublication | null;
  getDraftSaveCount: () => number;
  getPreviewDraftSaveCount: () => number;
  getPreviewPublication: () => AuthorPublication;
  getAssetFetchCount: () => number;
  triggerConflictOnNextSave: () => void;
  triggerConflictOnNextImport: () => void;
}

export async function mockAuthoringApi(page: Page): Promise<AuthoringMock> {
  let draftVersion = 1;
  let publication: AuthorPublication = {
    title: 'Authoring E2E Book',
    creators: ['Ada Lovelace'],
    language: 'en',
    identifier: 'urn:uuid:authoring-e2e',
    description: 'An E2E test publication',
    publisher: '',
    rights: '',
    coverImageAssetId: null,
    stylesheetAssetIds: [],
    chapters: [
      {
        id: 'chapter-1',
        title: 'Chapter 1',
        order: 0,
        contentHtml: '<p>Initial chapter text.</p>',
      },
    ],
  };
  const assets: AuthorAssetMetadata[] = [];
  const assetContents = new Map<string, Buffer>();
  const assetIds = new Map<string, string>();
  let publishedPublication: AuthorPublication | null = null;
  let draftSaveCount = 0;
  let conflictNextSave = false;
  let conflictNextImport = false;
  let assetFetchCount = 0;

  await page.route('**/api/admin/login', async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          token: 'admin-test-token',
          user: { id: 'admin-1', email: 'admin@example.com', role: 'admin' },
        },
      }),
    });
  });

  await page.route('**/api/admin/books', async (route: Route) => {
    await route.fulfill({
      json: {
        ok: true,
        data: [
          {
            id: BOOK_ID,
            slug: 'author-e2e-book',
            title: 'Authoring E2E Book',
            authorName: 'Ada Lovelace',
            description: 'An E2E test publication',
            language: 'en',
            visibility: 'private',
            coverImageUrl: null,
            publishedAt: null,
          },
        ],
      },
    });
  });

  await page.route('**/api/author/books', async (route: Route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }

    const body = route.request().postDataJSON() as {
      title: string;
      authorName?: string;
      slug: string;
    };
    publication = {
      ...publication,
      title: body.title,
      creators: body.authorName ? [body.authorName] : publication.creators,
    };
    await route.fulfill({
      status: 201,
      json: {
        ok: true,
        data: {
          bookId: BOOK_ID,
          slug: body.slug,
          title: body.title,
          draftVersion,
          publication,
        },
      },
    });
  });

  await page.route('**/api/author/books/*/manuscript', async (route: Route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        json: {
          ok: true,
          data: {
            bookId: BOOK_ID,
            bookSlug: 'author-e2e-book',
            publication,
            draftVersion,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      });
      return;
    }

    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { publication: AuthorPublication };
      draftSaveCount += 1;
      if (conflictNextSave) {
        conflictNextSave = false;
        draftVersion += 1;
        publication = {
          ...body.publication,
          chapters: body.publication.chapters.map((chapter, index) =>
            index === 0
              ? { ...chapter, contentHtml: '<p>Remote draft after conflict.</p>' }
              : chapter,
          ),
        };
        await route.fulfill({
          status: 409,
          json: {
            ok: false,
            error: {
              code: 'CONCURRENCY_CONFLICT',
              message:
                'The manuscript was updated by another session. Please reload to review the latest changes.',
              currentVersion: draftVersion,
              currentDraft: publication,
            },
          },
        });
        return;
      }
      draftVersion += 1;
      publication = body.publication;
      await route.fulfill({
        json: {
          ok: true,
          data: {
            bookId: BOOK_ID,
            bookSlug: 'author-e2e-book',
            publication,
            draftVersion,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      });
      return;
    }

    await route.continue();
  });

  await page.route('**/api/author/books/*/assets**', async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const assetId = path.endsWith('/assets')
      ? null
      : decodeURIComponent(path.split('/').at(-1) ?? '');

    if (request.method() === 'GET' && assetId === null) {
      await route.fulfill({ json: { ok: true, data: { assets } } });
      return;
    }

    if (request.method() === 'PUT' && assetId) {
      const contentType = request.headers()['content-type'] ?? 'application/octet-stream';
      const name = decodeURIComponent(request.headers()['x-asset-name'] ?? 'asset');
      const requestBody = request.postDataBuffer();
      const data =
        requestBody?.byteLength && requestBody.byteLength > 0
          ? requestBody
          : (ASSET_UPLOAD_FIXTURES.get(name) ?? Buffer.alloc(0));
      const asset: AuthorAssetMetadata = {
        id: assetId,
        name,
        mediaType: contentType as AuthorAssetMetadata['mediaType'],
        sizeBytes: data.byteLength,
        sha256: '0'.repeat(64),
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      assets.push(asset);
      assetIds.set(name, assetId);
      assetContents.set(assetId, data);
      await route.fulfill({ json: { ok: true, data: { asset } } });
      return;
    }

    if (request.method() === 'GET' && assetId) {
      assetFetchCount += 1;
      const asset = assets.find((item) => item.id === assetId);
      const data = assetContents.get(assetId);
      if (!asset || !data) {
        await route.fulfill({ status: 404, json: { ok: false, error: { code: 'NOT_FOUND' } } });
        return;
      }
      await route.fulfill({ contentType: asset.mediaType, body: data });
      return;
    }

    if (request.method() === 'DELETE' && assetId) {
      const index = assets.findIndex((asset) => asset.id === assetId);
      if (index !== -1) assets.splice(index, 1);
      assetContents.delete(assetId);
      await route.fulfill({ json: { ok: true, data: { deleted: true } } });
      return;
    }

    await route.continue();
  });

  await page.route('**/api/author/books/*/publish', async (route: Route) => {
    publishedPublication = JSON.parse(JSON.stringify(publication)) as AuthorPublication;
    await route.fulfill({
      status: 201,
      json: {
        ok: true,
        data: {
          bookId: BOOK_ID,
          fileId: 'file-published-1',
          revision: 1,
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          fileSize: 4096,
          status: 'published',
        },
      },
    });
  });

  await page.route('**/api/author/books/*/import-epub', async (route: Route) => {
    if (conflictNextImport) {
      conflictNextImport = false;
      await route.fulfill({
        status: 409,
        json: {
          ok: false,
          error: {
            code: 'CONCURRENCY_CONFLICT',
            message:
              'The manuscript was updated by another session. Please reload to review the latest changes.',
          },
        },
      });
      return;
    }
    draftVersion += 1;
    publication = {
      ...publication,
      chapters: [
        ...publication.chapters,
        {
          id: 'chapter-imported',
          title: 'Imported Chapter',
          order: publication.chapters.length,
          contentHtml: '<p>Imported EPUB content.</p>',
        },
      ],
    };
    await route.fulfill({
      json: {
        ok: true,
        data: {
          bookId: BOOK_ID,
          draftVersion,
          publication,
          assetsCreated: 1,
          assetsSkipped: 0,
          chaptersImported: 1,
          warnings: [],
        },
      },
    });
  });
  return {
    getAssetId: (name: string) => assetIds.get(name),
    getPublishedPublication: () => publishedPublication,
    getDraftSaveCount: () => draftSaveCount,
    getPreviewDraftSaveCount: () => draftSaveCount,
    getPreviewPublication: () => publication,
    getAssetFetchCount: () => assetFetchCount,
    triggerConflictOnNextSave: () => {
      conflictNextSave = true;
    },
    triggerConflictOnNextImport: () => {
      conflictNextImport = true;
    },
  };
}
