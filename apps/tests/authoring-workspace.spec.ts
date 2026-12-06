import { Buffer } from 'node:buffer';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { AuthorAssetMetadata, AuthorPublication } from '@do-epub-studio/shared';
import { loginAsAdmin } from './fixtures';

const BOOK_ID = 'book-author-1';
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
  'base64',
);

const CSS_BYTES = Buffer.from('p { color: #123456; text-align: justify; }', 'utf8');
const ASSET_UPLOAD_FIXTURES = new Map<string, Buffer>([
  ['diagram.png', PNG_BYTES],
  ['book.css', CSS_BYTES],
]);

async function mockAuthoringApi(page: Page) {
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
    getPreviewDraftSaveCount: () => previewDraftSaveCount,
    getAssetFetchCount: () => assetFetchCount,
    triggerConflictOnNextSave: () => {
      conflictNextSave = true;
    },
    triggerConflictOnNextImport: () => {
      conflictNextImport = true;
    },
  };
}

test.describe('EPUB authoring workspace and publishing pipeline', () => {
  test('creates, edits, previews, and publishes an asset-backed EPUB 3 manuscript accessibly', async ({
    page,
  }) => {
    const mock = await mockAuthoringApi(page);
    const originalViewport = page.viewportSize() ?? { width: 1280, height: 720 };
    await loginAsAdmin(page);

    await page.getByRole('button', { name: /Create.*Book/i }).click();
    const createDialog = page.getByRole('dialog', { name: 'Create New Book' });
    await expect(createDialog).toBeVisible();
    await createDialog.getByRole('button', { name: 'Author from scratch' }).click();
    await createDialog.getByLabel('Book Title').fill('Authoring E2E Book');
    await createDialog.getByLabel('Author Name').fill('Ada Lovelace');
    await createDialog.getByLabel('Manuscript template').selectOption('blank');
    await createDialog.getByRole('button', { name: 'Create manuscript' }).click();

    await expect(page).toHaveURL(new RegExp(`/admin/books/${BOOK_ID}/author`), {
      timeout: 15000,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Authoring E2E Book' })).toBeVisible();
    await expect(page.getByText('Saved')).toBeVisible();

    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations).toEqual([]);

    const addChapter = page.getByRole('button', { name: 'Add chapter' });
    await addChapter.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Manuscript chapters (2)' })).toBeVisible();
    await page.getByRole('button', { name: 'Move Chapter 2 up' }).click();

    const chapterTitle = page.getByLabel('Chapter title');
    await chapterTitle.fill('Prologue: The Awakening');
    const contentEditor = page.getByLabel('Content (Semantic XHTML)');
    await contentEditor.fill('<h2>Reader preview heading</h2><p>A new chapter begins.</p>');

    await page.getByLabel('Choose an image or stylesheet').setInputFiles({
      name: 'diagram.png',
      mimeType: 'image/png',
      buffer: PNG_BYTES,
    });
    await page.getByRole('button', { name: 'Upload asset' }).click();
    await expect(page.getByText('diagram.png', { exact: true })).toBeVisible();
    const imageAssetId = mock.getAssetId('diagram.png');
    expect(imageAssetId).toBeTruthy();
    await page.getByRole('button', { name: 'Insert diagram.png in chapter' }).click();
    await expect(contentEditor).toHaveValue(new RegExp(`asset:${imageAssetId}`));

    await page.getByLabel('Choose an image or stylesheet').setInputFiles({
      name: 'book.css',
      mimeType: 'text/css',
      buffer: CSS_BYTES,
    });
    await page.getByRole('button', { name: 'Upload asset' }).click();
    const stylesheet = page.getByRole('checkbox', { name: 'Use book.css as a stylesheet' });
    await expect(stylesheet).toBeVisible();
    await stylesheet.check();

    await page.getByRole('button', { name: 'Metadata' }).click();
    const metadataDialog = page.getByRole('dialog', { name: 'Publication metadata' });
    await metadataDialog.getByLabel('Publication title').fill('Authoring E2E Book');
    await metadataDialog.getByLabel('Creators').fill('Ada Lovelace\nAugusta King');
    await metadataDialog.getByLabel('Language (BCP 47)').fill('en-GB');
    await expect(metadataDialog.getByLabel('Language (BCP 47)')).toHaveValue('en-GB');
    await metadataDialog.getByLabel('Identifier').fill('urn:uuid:authoring-e2e-final');
    await metadataDialog
      .getByLabel('Description')
      .fill('A finished publication with local assets.');
    await metadataDialog.getByLabel('Publisher').fill('Analytical Press');
    await metadataDialog.getByLabel('Rights').fill('Public Domain');
    await metadataDialog.getByLabel('Cover image').selectOption(imageAssetId!);
    await expect(metadataDialog.getByLabel('Language (BCP 47)')).toHaveValue('en-GB');
    await expect(metadataDialog.getByLabel('Identifier')).toHaveValue(
      'urn:uuid:authoring-e2e-final',
    );
    await metadataDialog.getByRole('button', { name: 'Done' }).click();

    const savesBeforePreviewEdit = mock.getDraftSaveCount();
    const previewFlushMarker = 'Latest manuscript snapshot before preview.';
    await contentEditor.fill(
      `<h2>Reader preview heading</h2><p>${previewFlushMarker}</p><img src="asset:${imageAssetId}" alt="Diagram">`,
    );
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(
      page.getByText('This EPUB preview uses the production reader and sanitizer.'),
    ).toBeVisible();
    const preview = page.getByTestId('author-epub-preview');
    await expect(preview).toHaveAttribute('aria-busy', 'false', { timeout: 45000 });
    await expect(preview.locator('iframe')).toHaveAttribute('title', 'EPUB reader preview');
    const previewFrameSize = await preview.locator('iframe').evaluate((iframe) => {
      const { width, height } = iframe.getBoundingClientRect();
      return { width, height };
    });
    expect(previewFrameSize.width).toBeGreaterThan(200);
    expect(previewFrameSize.height).toBeGreaterThan(200);
    const readerFrame = page.frameLocator('[data-testid="author-epub-preview"] iframe');
    await expect(readerFrame.locator('body')).toContainText('Reader preview heading');
    await expect(
      readerFrame.getByRole('heading', { name: 'Prologue: The Awakening' }),
    ).toBeVisible();
    const renderedTextColor = await readerFrame
      .locator('p')
      .first()
      .evaluate((paragraph) => {
        return getComputedStyle(paragraph).color;
      });
    expect(renderedTextColor).toBe('rgb(18, 52, 86)');
    await expect(readerFrame.locator('body')).toContainText(previewFlushMarker);
    expect(mock.getPreviewDraftSaveCount()).toBeGreaterThan(savesBeforePreviewEdit);
    expect(mock.getPreviewPublication()?.chapters[0]?.contentHtml).toContain(previewFlushMarker);
    const renderedImage = readerFrame.locator('img');
    await expect(renderedImage).toHaveCount(1);
    const imageDetails = await renderedImage.evaluate((image: HTMLImageElement) => ({
      src: image.getAttribute('src'),
      currentSrc: image.currentSrc,
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      frame: {
        width: image.getBoundingClientRect().width,
        height: image.getBoundingClientRect().height,
      },
    }));
    expect(imageDetails.naturalWidth, JSON.stringify(imageDetails)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(readerFrame.locator('body')).toContainText('Initial chapter text.');

    const previewPublication = mock.getPreviewPublication();
    if (!previewPublication) throw new Error('Reader preview did not load a saved publication');
    const stylesheetAssetId = mock.getAssetId('book.css');
    if (!stylesheetAssetId || !imageAssetId) {
      throw new Error('Reader preview did not load its local asset IDs');
    }
    const expectedChapters = [...previewPublication.chapters]
      .sort((left, right) => left.order - right.order)
      .map(({ id, title }) => ({ id, title }));
    const loaderModuleUrl = `/@fs${new URL('../../packages/reader-core/src/epub-loader.ts', import.meta.url).pathname}`;
    const packagerModuleUrl = `/@fs${new URL('../../packages/reader-core/src/packager/packager.ts', import.meta.url).pathname}`;
    const loaderContract = await page.evaluate(
      async ({
        loaderModuleUrl,
        packagerModuleUrl,
        publication,
        assets,
        imageId,
        stylesheetId,
      }) => {
        const [{ createEpubLoader }, { packageEpub3 }] = await Promise.all([
          import(loaderModuleUrl),
          import(packagerModuleUrl),
        ]);
        const packagedAssets = assets.map(({ id, mediaType, bytes }) => ({
          id,
          mediaType,
          data: new Uint8Array(bytes),
        }));
        const epubBytes = await packageEpub3(publication, packagedAssets, {
          identifier: 'urn:uuid:5d1f4318-e9f2-4e6b-89fd-2cb8f2e6398d',
          modifiedAt: '2026-01-01T00:00:00.000Z',
        });
        const loader = createEpubLoader();
        try {
          await loader.load(epubBytes);
          const book = loader.getBook();
          if (!book?.archive) throw new Error('Reader loader did not expose the EPUB archive');
          const [stylesheet, image] = await Promise.all([
            book.archive.getText(`/OEBPS/styles/${stylesheetId}.css`),
            book.archive.getBlob(`/OEBPS/assets/${imageId}.png`),
          ]);
          return {
            metadata: loader.getMetadata(),
            toc: loader.getToc().map(({ label, href }) => ({ label, href })),
            spine: loader.getSpineItems().map(({ href }) => href),
            stylesheet,
            imageSize: image?.size ?? 0,
          };
        } finally {
          loader.destroy();
        }
      },
      {
        loaderModuleUrl,
        packagerModuleUrl,
        publication: previewPublication,
        assets: [
          { id: imageAssetId, mediaType: 'image/png', bytes: Array.from(PNG_BYTES) },
          { id: stylesheetAssetId, mediaType: 'text/css', bytes: Array.from(CSS_BYTES) },
        ],
        imageId: imageAssetId,
        stylesheetId: stylesheetAssetId,
      },
    );
    expect(loaderContract.metadata).toMatchObject({
      title: 'Authoring E2E Book',
      creator: 'Augusta King',
      language: 'en-GB',
    });
    expect(loaderContract.toc.map(({ label }) => label)).toEqual(
      expectedChapters.map(({ title }) => title),
    );
    const tocChapterIds = loaderContract.toc.map(
      ({ href }) => expectedChapters.find(({ id }) => href.includes(id))?.id,
    );
    const spineChapterIds = loaderContract.spine.map(
      (href) => expectedChapters.find(({ id }) => href.includes(id))?.id,
    );
    expect(tocChapterIds).toEqual(expectedChapters.map(({ id }) => id));
    expect(spineChapterIds).toEqual(expectedChapters.map(({ id }) => id));
    expect(loaderContract.stylesheet).toContain('#123456');
    expect(loaderContract.imageSize).toBe(PNG_BYTES.length);

    for (const viewport of [
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const iframe = preview.locator('iframe');
      await expect
        .poll(async () => iframe.evaluate((frame) => frame.getBoundingClientRect().width), {
          timeout: 15000,
        })
        .toBeGreaterThan(200);
      await expect
        .poll(async () => iframe.evaluate((frame) => frame.getBoundingClientRect().height), {
          timeout: 15000,
        })
        .toBeGreaterThan(200);
      await expect(iframe).toHaveAttribute('title', 'EPUB reader preview');
      await expect(readerFrame.locator('body')).toContainText('Reader preview heading');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );
    }

    await page.setViewportSize(originalViewport);
    await expect
      .poll(async () =>
        preview.locator('iframe').evaluate((frame) => frame.getBoundingClientRect().width),
      )
      .toBeGreaterThan(200);
    await expect(preview.locator('iframe')).toHaveAttribute('title', 'EPUB reader preview');
    await expect(readerFrame.locator('body')).toContainText('Reader preview heading');
    await page.getByRole('button', { name: 'Editor', exact: true }).click();
    mock.triggerConflictOnNextSave();
    await contentEditor.fill('<h2>Uncommitted local copy</h2><p>Local work.</p>');
    await expect(page.getByRole('alert')).toContainText(
      'This manuscript changed in another session.',
    );
    await page.getByRole('button', { name: 'Reload latest draft' }).click();
    await expect(contentEditor).toHaveValue(/Remote draft after conflict/);
    await contentEditor.fill(
      `<h2>Final publish snapshot</h2><p>Last-minute copy.</p><img src="asset:${imageAssetId}" alt="Diagram">`,
    );
    await page.getByRole('button', { name: 'Publish as EPUB 3' }).click();
    const publishDialog = page.getByRole('dialog', { name: 'Publish EPUB 3 publication' });
    await expect(publishDialog).toBeVisible();
    await publishDialog.getByRole('button', { name: 'Confirm and publish' }).click();

    await expect(page.getByText('Publication published')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Revision #1/)).toBeVisible();
    await expect(page.getByText(/SHA-256:/)).toBeVisible();

    const published = mock.getPublishedPublication();
    expect(published?.chapters.map((chapter) => chapter.title)).toEqual([
      'Prologue: The Awakening',
      'Chapter 1',
    ]);
    expect(published?.chapters[0]?.contentHtml).toContain('Final publish snapshot');
    expect(published?.chapters[0]?.contentHtml).toContain(`asset:${imageAssetId}`);
    expect(published?.creators).toEqual(['Ada Lovelace', 'Augusta King']);
    expect(published?.language).toBe('en-GB');
    expect(published?.identifier).toBe('urn:uuid:authoring-e2e-final');
    expect(published?.coverImageAssetId).toBe(imageAssetId);
    expect(published?.stylesheetAssetIds).toContain(mock.getAssetId('book.css'));
  });

  test('chapter preview reflects live sanitized edits, referenced-only assets, and chapter switches', async ({
    page,
  }) => {
    const mock = await mockAuthoringApi(page);
    await loginAsAdmin(page);

    await page.getByRole('button', { name: /Create.*Book/i }).click();
    const createDialog = page.getByRole('dialog', { name: 'Create New Book' });
    await expect(createDialog).toBeVisible();
    await createDialog.getByRole('button', { name: 'Author from scratch' }).click();
    await createDialog.getByLabel('Book Title').fill('Preview E2E Book');
    await createDialog.getByLabel('Author Name').fill('Ada Lovelace');
    await createDialog.getByLabel('Manuscript template').selectOption('blank');
    await createDialog.getByRole('button', { name: 'Create manuscript' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/books/${BOOK_ID}/author`), {
      timeout: 15000,
    });

    // The chapter preview is always visible in the editor.
    const preview = page.getByTestId('author-chapter-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Initial chapter text.');

    // Live edits render immediately — no autosave wait, and scripts never run.
    const contentEditor = page.getByLabel('Content (Semantic XHTML)');
    await contentEditor.fill('<p>Live text</p><script>window.__unsafe=1</script>');
    await expect(preview).toContainText('Live text');
    await expect(preview).not.toContainText('window.__unsafe');
    expect(
      await page.evaluate(() => {
        const probe = window as { __unsafe?: number };
        return probe.__unsafe;
      }),
    ).toBeUndefined();

    // Uploading an asset does not fetch it until a chapter references it.
    expect(mock.getAssetFetchCount()).toBe(0);
    await page.getByLabel('Choose an image or stylesheet').setInputFiles({
      name: 'diagram.png',
      mimeType: 'image/png',
      buffer: PNG_BYTES,
    });
    await page.getByRole('button', { name: 'Upload asset' }).click();
    await expect(page.getByText('diagram.png', { exact: true })).toBeVisible();
    const imageAssetId = mock.getAssetId('diagram.png');
    expect(imageAssetId).toBeTruthy();
    expect(mock.getAssetFetchCount()).toBe(0);

    // Insert the image: exactly one fetch happens and the preview shows a blob URL.
    await page.getByRole('button', { name: 'Insert diagram.png in chapter' }).click();
    await expect(preview.locator('img')).toHaveCount(1);
    await expect(preview.locator('img')).toHaveAttribute('src', /^blob:/);
    expect(mock.getAssetFetchCount()).toBe(1);

    // Deleting the referenced asset turns the image into a visible placeholder.
    await page.getByRole('button', { name: 'Remove diagram.png' }).click();
    await expect(preview.locator('img')).toHaveCount(0);
    await expect(preview.locator('[role="img"]')).toHaveAttribute('aria-label', 'Diagram');

    // Switching chapters replaces the preview content without stale text.
    await page.getByRole('button', { name: 'Add chapter' }).click();
    await expect(page.getByRole('heading', { name: 'Manuscript chapters (2)' })).toBeVisible();
    await page.getByRole('button', { name: 'Move Chapter 2 up' }).click();
    await expect(preview).not.toContainText('Live text');
    await expect(preview).toContainText('Start writing this chapter here.');
  });

  test('imports a published EPUB into the draft with replacement confirmation and conflict recovery', async ({
    page,
  }) => {
    const mock = await mockAuthoringApi(page);
    await loginAsAdmin(page);

    await page.getByRole('button', { name: /Create.*Book/i }).click();
    const createDialog = page.getByRole('dialog', { name: 'Create New Book' });
    await expect(createDialog).toBeVisible();
    await createDialog.getByRole('button', { name: 'Author from scratch' }).click();
    await createDialog.getByLabel('Book Title').fill('Import E2E Book');
    await createDialog.getByLabel('Author Name').fill('Ada Lovelace');
    await createDialog.getByLabel('Manuscript template').selectOption('blank');
    await createDialog.getByRole('button', { name: 'Create manuscript' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/books/${BOOK_ID}/author`), {
      timeout: 15000,
    });

    await page.getByRole('button', { name: 'Import from published EPUB' }).click();
    const importDialog = page.getByRole('dialog', { name: 'Import from published EPUB' });
    await expect(importDialog).toBeVisible();
    await expect(importDialog).toContainText(/Current draft version 1 will be replaced\./);
    await importDialog.getByRole('button', { name: 'Replace draft' }).click();

    await expect(page.getByText('Draft imported')).toBeVisible({ timeout: 15000 });
    await expect(importDialog).toContainText(/1 chapters imported · 1 assets created · 0 skipped/);
    await importDialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('heading', { name: 'Manuscript chapters (2)' })).toBeVisible();

    // Importing again over an out-of-date draft surfaces the conflict banner.
    mock.triggerConflictOnNextImport();
    await page.getByRole('button', { name: 'Import from published EPUB' }).click();
    await importDialog.getByRole('button', { name: 'Replace draft' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'This manuscript changed in another session.',
    );
    await page.getByRole('button', { name: 'Reload latest draft' }).click();
    await expect(page.getByRole('heading', { name: 'Manuscript chapters (2)' })).toBeVisible();
  });
});
