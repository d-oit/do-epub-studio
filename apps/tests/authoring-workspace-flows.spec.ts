import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './fixtures';
import { BOOK_ID, PNG_BYTES, mockAuthoringApi } from './authoring-mock-api';

// ---------------------------------------------------------------------------
// EPUB authoring workspace: chapter preview and import flows
// ---------------------------------------------------------------------------

test.describe('EPUB authoring workspace flows', () => {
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

    const preview = page.getByTestId('author-chapter-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Initial chapter text.');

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

    await page.getByRole('button', { name: 'Insert diagram.png in chapter' }).click();
    await expect(preview.locator('img')).toHaveCount(1);
    await expect(preview.locator('img')).toHaveAttribute('src', /^blob:/);
    expect(mock.getAssetFetchCount()).toBe(1);

    await expect(page.getByRole('button', { name: 'Remove diagram.png' })).toBeDisabled();
    await expect(page.getByText('Used in the current draft')).toBeVisible();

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

    mock.triggerConflictOnNextImport();
    await page.getByRole('button', { name: 'Import from published EPUB' }).click();
    await importDialog.getByRole('button', { name: 'Replace draft' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'This manuscript changed in another session.' }),
    ).toBeVisible();
    await importDialog.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Reload latest draft' }).click();
    await expect(page.getByRole('heading', { name: 'Manuscript chapters (2)' })).toBeVisible();
  });
});
