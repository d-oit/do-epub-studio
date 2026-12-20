import { test, expect, type Page } from '@playwright/test';
import {
  TEST_USER,
  LOGIN_RESPONSE,
  mockReaderApi,
  loginAsReader,
  clickToolbarButton,
  suppressWorkboxErrors,
  createMinimalEpub,
  EPUB_CONTENT_FRAME_SELECTOR,
  type EpubChapter,
} from './fixtures';

const SEARCH_BOOK_USER = { ...TEST_USER, bookSlug: 'search-test-book' };

const SEARCH_LOGIN_RESPONSE = {
  ...LOGIN_RESPONSE,
  data: {
    ...LOGIN_RESPONSE.data,
    sessionToken: 'test-session-token-search',
    book: {
      id: 'book-search',
      slug: SEARCH_BOOK_USER.bookSlug,
      title: 'Search Test Book',
      authorName: 'Test Author',
    },
  },
};

// Distinct target passages per chapter so a navigation assertion proves the
// intended hit was reached, not merely that the panel closed. Long headings
// and excerpts exercise wrapped layout (issue #1657).
const NAV_CHAPTERS: EpubChapter[] = [
  {
    id: 'c1',
    href: 'chapter1.xhtml',
    title: 'The Red Door and the Long Corridor of the Beginning of Everything',
    body: '<h1>The Red Door</h1><p>alice opened the red door at dawn while the corridor stretched endlessly behind her.</p><p>bob waited by the window with a lantern.</p>',
  },
  {
    id: 'c2',
    href: 'chapter2.xhtml',
    title: 'The Silver Stair and the Clockwork Landing Above the Clouds',
    body: '<h1>The Silver Stair</h1><p>alice climbed the silver stair at noon past the clockwork landing.</p><p>bob followed with a folded map.</p>',
  },
  {
    id: 'c3',
    href: 'chapter3.xhtml',
    title: 'The Golden Key',
    body: '<h1>The Golden Key</h1><p>alice found the golden key at dusk under the garden wall.</p><p>bob locked the garden gate.</p>',
  },
];

// 51 hits inside one chapter plus one more in the next: page one fills at 50
// and the continuation cursor must resume mid-chapter (issue #1662).
const PAGING_CHAPTERS: EpubChapter[] = [
  {
    id: 'c1',
    href: 'chapter1.xhtml',
    title: 'The Long Chapter',
    body: `<h1>The Long Chapter</h1>${Array.from(
      { length: 51 },
      (_, i) => `<p>alice passage number ${i + 1} of the long chapter.</p>`,
    ).join('')}`,
  },
  {
    id: 'c2',
    href: 'chapter2.xhtml',
    title: 'The Last Page',
    body: '<h1>The Last Page</h1><p>alice closed the final page quietly.</p>',
  },
];

function loginResponseFor(slug: string, title: string) {
  return {
    ...SEARCH_LOGIN_RESPONSE,
    data: {
      ...SEARCH_LOGIN_RESPONSE.data,
      book: { ...SEARCH_LOGIN_RESPONSE.data.book, slug, title },
    },
  };
}

async function openSearch(page: Page, slug: string) {
  await expect(page).toHaveURL(new RegExp(`/read/${slug}$`));
  await expect(page.getByRole('button', { name: 'Contents' })).toBeVisible({ timeout: 30000 });
  await clickToolbarButton(page, /Search/i);
  await expect(page.getByRole('search')).toBeVisible();
}

test.describe('In-book search', () => {
  test.beforeEach(async ({ page }) => {
    await mockReaderApi(page, {
      bookSlug: SEARCH_BOOK_USER.bookSlug,
      loginResponse: SEARCH_LOGIN_RESPONSE,
      includeLogout: false,
    });
  });

  test('@mobile opens search panel and accepts input', async ({ page }) => {
    suppressWorkboxErrors(page);
    await loginAsReader(page, SEARCH_BOOK_USER.bookSlug);
    await openSearch(page, SEARCH_BOOK_USER.bookSlug);

    const searchbox = page.getByRole('searchbox');
    await searchbox.fill('Alice');
    await expect(searchbox).toHaveValue('Alice');
  });

  test('@mobile closes search panel via close button', async ({ page }) => {
    suppressWorkboxErrors(page);
    await loginAsReader(page, SEARCH_BOOK_USER.bookSlug);
    await openSearch(page, SEARCH_BOOK_USER.bookSlug);

    const closeButton = page.getByRole('button', { name: /Close|Dismiss/i });
    await expect(closeButton).toBeVisible();
    await closeButton.click();
    await expect(page.getByRole('search')).not.toBeVisible();
  });

  test('@mobile @smoke search panel shows empty state for no results', async ({ page }) => {
    suppressWorkboxErrors(page);
    await loginAsReader(page, SEARCH_BOOK_USER.bookSlug);
    await openSearch(page, SEARCH_BOOK_USER.bookSlug);
    const searchbox = page.getByRole('searchbox');
    await searchbox.fill('zzznonexistent');

    // Consumer-visible empty state (t('reader.searchNoResults') === 'No matches').
    // The old check OR-ed in `true`, so an absent empty state passed the test.
    await expect(page.getByText('No matches')).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('In-book search navigation and layout (issue #1657)', () => {
  const slug = 'search-nav-book';

  test.beforeEach(async ({ page }) => {
    await mockReaderApi(page, {
      bookSlug: slug,
      loginResponse: loginResponseFor(slug, 'Search Navigation Book'),
      epubBuffer: createMinimalEpub(NAV_CHAPTERS, { title: 'Search Navigation Book' }),
      includeLogout: false,
    });
    suppressWorkboxErrors(page);
    await loginAsReader(page, slug);
    await openSearch(page, slug);
  });

  test('@mobile @smoke activates a later chapter by pointer and renders its passage', async ({
    page,
  }) => {
    await page.getByRole('searchbox').fill('alice');
    const result = page.getByRole('button', { name: /Search result 2: The Silver Stair/ });
    await expect(result).toBeVisible({ timeout: 15_000 });

    await result.click();
    // The rendered frame — not just the panel — must show the intended passage.
    const frame = page.frameLocator(EPUB_CONTENT_FRAME_SELECTOR).first();
    await expect(
      frame.getByText('alice climbed the silver stair at noon', { exact: false }),
    ).toBeVisible({
      timeout: 15_000,
    });
  });

  test('@mobile activates a later chapter by keyboard and renders its passage', async ({
    page,
  }) => {
    await page.getByRole('searchbox').fill('alice');
    const result = page.getByRole('button', { name: /Search result 3: The Golden Key/ });
    await expect(result).toBeVisible({ timeout: 15_000 });

    await result.focus();
    await expect(result).toBeFocused();
    await page.keyboard.press('Enter');

    const frame = page.frameLocator(EPUB_CONTENT_FRAME_SELECTOR).first();
    await expect(
      frame.getByText('alice found the golden key at dusk', { exact: false }),
    ).toBeVisible({
      timeout: 15_000,
    });
  });

  test('@mobile keeps wrapped hits readable at narrow width with enlarged text', async ({
    page,
  }) => {
    // Narrow viewport plus enlarged root text: wrapped chapter labels and
    // three-line excerpts must not overlap or clip horizontally.
    await page.setViewportSize({ width: 360, height: 640 });
    await page.addStyleTag({ content: 'html { font-size: 22px; }' });

    await page.getByRole('searchbox').fill('alice');
    const results = page.getByRole('button', { name: /Search result \d+:/ });
    await expect(results.first()).toBeVisible({ timeout: 15_000 });
    await expect(results).toHaveCount(3);

    const boxes = await results.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
      }),
    );
    const panel = await page.getByRole('search').boundingBox();
    expect(panel).not.toBeNull();
    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i];
      if (!box || !panel) continue;
      // No horizontal clipping inside the panel.
      expect(box.left).toBeGreaterThanOrEqual(panel.x - 1);
      expect(box.right).toBeLessThanOrEqual(panel.x + panel.width + 1);
      // Adjacent hits never overlap vertically.
      const next = boxes[i + 1];
      if (next) expect(box.bottom).toBeLessThanOrEqual(next.top + 1);
    }

    // The last hit is reachable by scrolling the list container.
    const last = results.last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  });

  test('@mobile resets scroll on an equal-sized replacement result set', async ({ page }) => {
    await page.getByRole('searchbox').fill('alice');
    const results = page.getByRole('button', { name: /Search result \d+:/ });
    await expect(results).toHaveCount(3, { timeout: 15_000 });

    // Scroll the result list away from the top.
    const scroller = page.locator('[data-container-name="search-panel"] .overflow-y-auto');
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    // 'bob' also yields exactly three hits — the count is unchanged, so only
    // an explicit scroll reset makes the first hit reachable again.
    await page.getByRole('searchbox').fill('bob');
    await expect(results).toHaveCount(3, { timeout: 15_000 });
    await expect
      .poll(async () => scroller.evaluate((el) => el.scrollTop), { timeout: 5000 })
      .toBe(0);
    await expect(results.first()).toBeInViewport();
  });
});

test.describe('In-book search continuation paging (issue #1662)', () => {
  const slug = 'search-paging-book';

  test.beforeEach(async ({ page }) => {
    await mockReaderApi(page, {
      bookSlug: slug,
      loginResponse: loginResponseFor(slug, 'Search Paging Book'),
      epubBuffer: createMinimalEpub(PAGING_CHAPTERS, { title: 'Search Paging Book' }),
      includeLogout: false,
    });
    suppressWorkboxErrors(page);
    await loginAsReader(page, slug);
    await openSearch(page, slug);
  });

  test('@mobile reaches hit 51 by keyboard and renders its actual passage', async ({ page }) => {
    await page.getByRole('searchbox').fill('alice');

    // Page one fills at 50 with honest "more unknown" wording.
    await expect(page.getByText('First 50 matches')).toBeVisible({ timeout: 20_000 });
    const loadMore = page.getByRole('button', { name: 'Load more results' });
    await expect(loadMore).toBeVisible();

    // Keyboard activation of the continuation action.
    await loadMore.focus();
    await page.keyboard.press('Enter');

    // Page two replaces the active page: hits 51 and 52, exact total now.
    await expect(page.getByText('52 matches')).toBeVisible({ timeout: 20_000 });
    const hit51 = page.getByRole('button', { name: /Search result 51: The Long Chapter/ });
    await expect(hit51).toBeVisible();
    // Focus moved to the first hit of the new page.
    await expect(hit51).toBeFocused();

    // Activating hit 51 renders its actual passage in the reader frame.
    await page.keyboard.press('Enter');
    const frame = page.frameLocator(EPUB_CONTENT_FRAME_SELECTOR).first();
    await expect(
      frame.getByText('alice passage number 51 of the long chapter', { exact: false }),
    ).toBeVisible({ timeout: 15_000 });
  });
});
