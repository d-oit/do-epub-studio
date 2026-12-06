import { test, expect, type Page, type Route } from '@playwright/test';
import { suppressWorkboxErrors } from './fixtures';

async function seedCreatorAuth(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'do-epub-auth',
      JSON.stringify({
        state: {
          sessionToken: 'creator-session-token',
          sessionExpiresAt: Date.now() + 86400000,
          bookId: 'book-1',
          bookSlug: 'test-book',
          bookTitle: 'Test Book',
          email: 'creator@example.com',
          capabilities: {
            canRead: true,
            canComment: true,
            canHighlight: true,
            canBookmark: true,
            canDownloadOffline: true,
            canExportNotes: true,
            canAuthor: true,
            canManageAccess: false,
          },
          isAuthenticated: true,
          isAdmin: false,
          sessionExpired: false,
        },
        version: 0,
      }),
    );
  });
}

test.describe('E3: Creator workspace route browser coverage', () => {
  test.beforeEach(async ({ page }) => {
    suppressWorkboxErrors(page);
    await seedCreatorAuth(page);
  });

  test('assignment-gated navigation and book listing on /creator', async ({ page }) => {
    await page.route('**/api/creator/books', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: [{ id: 'book-1', slug: 'test-book', title: 'The Great Creator Novel' }],
        }),
      });
    });

    await page.goto('/creator');

    // Heading and assigned books list visible
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('The Great Creator Novel')).toBeVisible();

    // Clicking book link navigates to feedback workspace
    await page.getByRole('link', { name: 'The Great Creator Novel' }).click();
    await expect(page).toHaveURL(/\/creator\/books\/book-1\/feedback$/);
  });

  test('direct workspace reload and feedback provenance labels', async ({ page }) => {
    await page.route('**/api/creator/books', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: [{ id: 'book-1', slug: 'test-book', title: 'The Great Creator Novel' }],
        }),
      });
    });
    await page.route('**/api/creator/books/book-1/feedback', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: [
            {
              id: 'fb-1',
              bookId: 'book-1',
              kind: 'suggestion',
              category: 'grammar',
              status: 'open',
              anchor: {
                chapterRef: 'chap01.xhtml',
                cfi: '/6/4[chap01]!/4/2',
                selectedText: 'Some questionable sentence',
              },
              body: 'Needs rephrasing for flow.',
              proposedText: 'A much better sentence for flow.',
              replyCount: 0,
              replies: [],
              createdAt: '2026-10-04T12:00:00Z',
              updatedAt: '2026-10-04T12:00:00Z',
            },
          ],
        }),
      });
    });

    await page.route('**/api/creator/books/book-1/references**', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: [] }),
      });
    });
    await page.route('**/api/creator/books/book-1/style**', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: null }),
      });
    });
    await page.route('**/api/creator/books/book-1/assistance-consent**', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { consentGiven: false } }),
      });
    });

    // Direct goto /creator/books/book-1/feedback
    await page.goto('/creator/books/book-1/feedback');

    // Title displayed from session or loaded books
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Needs rephrasing for flow.')).toBeVisible();

    // Feedback anchor and proposed text visible
    await expect(page.getByText('Some questionable sentence')).toBeVisible();

    // Reload page directly and verify state survives
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Needs rephrasing for flow.')).toBeVisible();
  });

  test('unassigned state and visible error alert on 403', async ({ page }) => {
    // Empty assigned books: renders empty unassigned state
    await page.route('**/api/creator/books', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: [] }),
      });
    });

    await page.goto('/creator');
    await expect(page.locator('text=/unassigned|not assigned|no books/i')).toBeVisible();

    // 403 error: renders error alert and retry button
    await page.route('**/api/creator/books', async (route: Route) => {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: { message: 'Not authorized as creator' } }),
      });
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: /retry/i })).toBeVisible();
  });

  test('applies an accepted suggestion to the author draft from a preview', async ({ page }) => {
    const feedback = {
      id: 'fb-1',
      bookId: 'book-1',
      kind: 'suggestion',
      category: 'grammar',
      status: 'accepted',
      anchor: {
        chapterRef: 'chap01.xhtml',
        cfi: '/6/4[chap01]!/4/2/1:0',
        selectedText: 'Some questionable sentence',
      },
      body: 'Needs rephrasing for flow.',
      proposedText: 'A much better sentence for flow.',
      replyCount: 0,
      replies: [],
      createdAt: '2026-10-04T12:00:00Z',
      updatedAt: '2026-10-04T12:00:00Z',
    };
    await page.route('**/api/creator/books', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: [{ id: 'book-1', slug: 'test-book', title: 'The Great Creator Novel' }],
        }),
      });
    });
    await page.route('**/api/creator/books/book-1/feedback**', async (route: Route) => {
      const detail = new URL(route.request().url()).pathname.endsWith('/fb-1');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: detail ? feedback : [feedback] }),
      });
    });
    await page.route('**/api/creator/books/book-1/references**', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: [] }),
      });
    });
    await page.route('**/api/creator/books/book-1/style**', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: null }),
      });
    });
    await page.route('**/api/creator/books/book-1/assistance-consent**', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { consentGiven: false } }),
      });
    });
    await page.route('**/api/author/books/book-1/manuscript', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { bookId: 'book-1', draftVersion: 2 } }),
      });
    });
    await page.route('**/api/author/books/book-1/apply-feedback/preview', async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            draftVersion: 2,
            items: [
              {
                feedbackId: 'fb-1',
                kind: 'suggestion',
                status: 'exact',
                chapterId: 'chap01',
                chapterTitle: 'Chapter 1',
                beforeText: 'Some questionable sentence',
                afterText: 'A much better sentence for flow.',
                note: null,
              },
            ],
          },
        }),
      });
    });
    await page.route('**/api/author/books/book-1/apply-feedback', async (route: Route) => {
      const body = route.request().postDataJSON() as { feedbackIds?: string[] };
      expect(body.feedbackIds).toEqual(['fb-1']);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            draftVersion: 3,
            publication: {
              title: 'The Great Creator Novel',
              creators: ['Ada'],
              language: 'en',
              chapters: [],
            },
            applied: [{ feedbackId: 'fb-1', status: 'exact', chapterId: 'chap01' }],
            skipped: [],
          },
        }),
      });
    });

    await page.goto('/creator/books/book-1/feedback');
    await expect(page.getByText('Needs rephrasing for flow.')).toBeVisible();
    await page.getByText('Needs rephrasing for flow.').click();

    await page.getByRole('button', { name: 'Apply to draft' }).click();
    const previewDialog = page.getByRole('dialog', { name: 'Apply feedback to draft' });
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).toContainText('Exact match');
    await expect(previewDialog.getByText('A much better sentence for flow.')).toBeVisible();
    await expect(previewDialog.getByText('Some questionable sentence')).toBeVisible();

    await previewDialog.getByRole('button', { name: 'Apply now' }).click();
    await expect(previewDialog.getByText('Feedback applied')).toBeVisible({ timeout: 15000 });
    await previewDialog.getByRole('button', { name: 'Done' }).click();

    await expect(
      page.getByRole('heading', { name: 'suggestion · grammar · Resolved' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'suggestion · grammar · Accepted' }),
    ).toHaveCount(0);
  });
});
