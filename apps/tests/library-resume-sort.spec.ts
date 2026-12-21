import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { suppressWorkboxErrors } from './fixtures';

// Issue #1658: My Library requests the opt-in resume sort on every page so an
// older in-progress title surfaces before the Load-more boundary. The route
// mock emulates the worker's resume ordering (unfinished first) and serves
// per-account datasets keyed by the bearer token, so the account-switch case
// exercises the client's session-generation reset.

const TOKEN_A = 'library-token-a';
const TOKEN_B = 'library-token-b';
const EMAIL_A = 'reader-a@example.com';
const EMAIL_B = 'reader-b@example.com';

interface LibraryBook {
  id: string;
  slug: string;
  title: string;
  authorName: string;
  visibility: string;
  coverImageUrl: null;
  description: null;
  language: string;
  progressPercent: number;
  progressUpdatedAt: string | null;
}

function makeBook(id: string, progressPercent: number): LibraryBook {
  return {
    id,
    slug: `slug-${id}`,
    title: `Title ${id}`,
    authorName: 'Test Author',
    visibility: 'private',
    coverImageUrl: null,
    description: null,
    language: 'en',
    progressPercent,
    progressUpdatedAt: progressPercent > 0 ? '2026-03-02T12:00:00Z' : null,
  };
}

/** Resume-ordered dataset: the old unfinished title first, then 59 newer ones. */
function datasetFor(prefix: string): LibraryBook[] {
  return [
    makeBook(`${prefix}-old-in-progress`, 45),
    ...Array.from({ length: 59 }, (_, i) =>
      makeBook(`${prefix}-new-${String(i + 1).padStart(2, '0')}`, 0),
    ),
  ];
}

function seedAuthScript(email: string, token: string): string {
  const persisted = {
    state: {
      sessionToken: token,
      sessionExpiresAt: Date.now() + 86400000,
      bookId: null,
      bookSlug: null,
      bookTitle: null,
      email,
      capabilities: null,
      isAuthenticated: true,
      isAdmin: false,
      sessionExpired: false,
    },
    version: 0,
  };
  return `window.localStorage.setItem('do-epub-auth', ${JSON.stringify(JSON.stringify(persisted))});`;
}

interface CapturedRequest {
  url: string;
  token: string | null;
}

async function mockLibraryApi(page: Page, captured: CapturedRequest[]) {
  // The list endpoint only: '/api/books?*' never matches '/api/books/<id>/...'.
  await page.route('**/api/books?*', async (route: Route) => {
    const url = new URL(route.request().url());
    const auth = route.request().headers()['authorization'] ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
    captured.push({ url: route.request().url(), token });

    const limit = Number(url.searchParams.get('limit') ?? '50');
    const offset = Number(url.searchParams.get('offset') ?? '0');
    const books = token === TOKEN_B ? datasetFor('b') : datasetFor('a');
    const items = books.slice(offset, offset + limit);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          items,
          total: books.length,
          page: Math.floor(offset / limit) + 1,
          pageSize: limit,
          hasMore: offset + items.length < books.length,
        },
      }),
    });
  });
}

async function seedSession(page: Page, email: string, token: string) {
  // Establish the origin, seed the persisted zustand auth, then enter.
  await page.goto('/login');
  await page.evaluate(seedAuthScript(email, token));
}

async function openLibrary(page: Page, email: string, token: string) {
  suppressWorkboxErrors(page);
  await seedSession(page, email, token);
  await page.goto('/library');
  await expect(page.getByRole('heading', { name: 'My Library' })).toBeVisible({
    timeout: 15_000,
  });
}

/** One title link per book (the h3 link); the cover link shares the name. */
function titleLinks(page: Page, prefix: string) {
  return page.locator('h3 a', { hasText: new RegExp(`^Title ${prefix}-`) });
}

test.describe('My Library resume sort (issue #1658)', () => {
  test('@mobile shows the older in-progress title before Load more and appends once', async ({
    page,
  }) => {
    const captured: CapturedRequest[] = [];
    await mockLibraryApi(page, captured);
    await openLibrary(page, EMAIL_A, TOKEN_A);

    // The older in-progress title is on the first page, before Load more.
    const oldTitle = page.getByRole('link', { name: 'Title a-old-in-progress' }).first();
    await expect(oldTitle).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Load More' })).toBeVisible();

    // Every page request opted into the resume sort.
    expect(captured.length).toBeGreaterThan(0);
    for (const request of captured) {
      expect(request.url).toContain('sort=resume');
    }

    // Load more appends the remaining books exactly once.
    await page.getByRole('button', { name: 'Load More' }).click();
    await expect(page.getByRole('link', { name: 'Title a-new-59' }).first()).toBeVisible({
      timeout: 15_000,
    });
    const cards = titleLinks(page, 'a');
    await expect(cards).toHaveCount(60);
    const names = await cards.evaluateAll((els) => els.map((el) => el.textContent ?? ''));
    expect(new Set(names).size).toBe(names.length);

    // The older title opens its correct reader location.
    await oldTitle.click();
    await expect(page).toHaveURL(/\/read\/slug-a-old-in-progress$/, { timeout: 15_000 });
  });

  test('@mobile repeats the resume flow on a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const captured: CapturedRequest[] = [];
    await mockLibraryApi(page, captured);
    await openLibrary(page, EMAIL_A, TOKEN_A);

    await expect(page.getByRole('link', { name: 'Title a-old-in-progress' }).first()).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole('button', { name: 'Load More' }).click();
    await expect(page.getByRole('link', { name: 'Title a-new-59' }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(titleLinks(page, 'a')).toHaveCount(60);
  });

  test('@mobile resets the shelf after switching accounts', async ({ page }) => {
    const captured: CapturedRequest[] = [];
    await mockLibraryApi(page, captured);
    await openLibrary(page, EMAIL_A, TOKEN_A);
    await expect(page.getByRole('link', { name: 'Title a-old-in-progress' }).first()).toBeVisible({
      timeout: 15_000,
    });

    // Switch accounts: replace the persisted session and reload.
    await page.evaluate(seedAuthScript(EMAIL_B, TOKEN_B));
    await page.reload();
    await expect(page.getByRole('link', { name: 'Title b-old-in-progress' }).first()).toBeVisible({
      timeout: 15_000,
    });
    // The previous account's shelf is gone, not merged.
    await expect(titleLinks(page, 'a')).toHaveCount(0);
    // The new account's requests carry its own token and the resume sort.
    const lastRequest = captured[captured.length - 1];
    expect(lastRequest?.token).toBe(TOKEN_B);
    expect(lastRequest?.url).toContain('sort=resume');
  });
});
