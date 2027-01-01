import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './fixtures';
import { BOOK_ID, CSS_BYTES, PNG_BYTES, mockAuthoringApi } from './authoring-mock-api';

// ---------------------------------------------------------------------------
// EPUB authoring workspace: full create → edit → preview → publish pipeline
// ---------------------------------------------------------------------------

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
      .getByLabel('Description', { exact: true })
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
    await page.getByRole('button', { name: 'Previous page' }).click();
    await expect(readerFrame.locator('body')).toContainText('Reader preview heading');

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
    await expect(
      page.getByRole('alert').filter({ hasText: 'This manuscript changed in another session.' }),
    ).toBeVisible();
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
});
