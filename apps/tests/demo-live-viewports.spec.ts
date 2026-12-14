import { test, expect, type Page } from '@playwright/test';
import {
  VIEWPORT_MATRIX,
  getHorizontalOverflowTargets,
  isHorizontallyContainedInViewport,
  type BoundingBox,
} from './viewport-matrix';
import { DEMO_BOOK_SLUG, demoAdminLogin, demoReaderLogin } from './demo-live-helpers';

// ---------------------------------------------------------------------------
// UI/UX viewport coverage on the live demo (GOAP-314).
//
// Walks the full 13-size viewport matrix (ADR-246) across every demo surface —
// login, help, reader, admin dashboard — on the Render demo origin, with the
// demo journeys from demo-live-helpers.ts and no route mocks.
//
// Runs only in the `live-demo` project (excluded from local/mock lanes).
// ---------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

/** Asserts the surface has a single main landmark and no horizontal overflow. */
async function assertResponsiveBasics(page: Page, surface: string): Promise<void> {
  await expect(page.getByRole('main'), `${surface}: exactly one main landmark`).toHaveCount(1);
  const overflow = await getHorizontalOverflowTargets(page);
  expect(overflow, `${surface}: horizontal overflow targets`).toEqual([]);
}

test.describe('Login surface across all viewports', () => {
  test('login card, fields, and demo actions fit every viewport', async ({ page }) => {
    for (const viewport of VIEWPORT_MATRIX) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/login?book=${DEMO_BOOK_SLUG}`, { waitUntil: 'domcontentloaded' });

      await assertResponsiveBasics(page, `login @ ${viewport.label}`);
      await expect(page.getByLabel('Email Address')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Try the demo', exact: true })).toBeVisible();

      const demoButton = page.getByRole('button', { name: 'Try the demo', exact: true });
      const box = (await demoButton.boundingBox()) as BoundingBox;
      expect(
        isHorizontallyContainedInViewport(box, viewport),
        `${viewport.label}: Try-the-demo button fits horizontally`,
      ).toBe(true);
    }
  });

  test('mobile surfaces show the brand header and compact info block', async ({ page }) => {
    for (const viewport of VIEWPORT_MATRIX.filter((vp) => vp.width < 640)) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/login?book=${DEMO_BOOK_SLUG}`, { waitUntil: 'domcontentloaded' });

      await expect(
        page.getByTestId('login-brand'),
        `${viewport.label}: brand header visible`,
      ).toBeVisible();
      await expect(
        page.getByTestId('login-about'),
        `${viewport.label}: compact info block visible`,
      ).toBeVisible();
    }
  });
});

test.describe('Help surface across all viewports', () => {
  test('help content stays readable without overflow at every viewport', async ({ page }) => {
    for (const viewport of VIEWPORT_MATRIX) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/help', { waitUntil: 'domcontentloaded' });

      await assertResponsiveBasics(page, `help @ ${viewport.label}`);
    }
  });
});

test.describe('Demo reader surface across all viewports', () => {
  test('reader toolbar and content stay usable at every viewport', async ({ page }) => {
    await demoReaderLogin(page);

    for (const viewport of VIEWPORT_MATRIX) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/read/${DEMO_BOOK_SLUG}`, { waitUntil: 'domcontentloaded' });

      await assertResponsiveBasics(page, `reader @ ${viewport.label}`);
      await expect(
        page.locator('[data-container-name="reader-toolbar"]'),
        `${viewport.label}: reader toolbar visible`,
      ).toBeVisible();

      const toolbar = page.locator('[data-container-name="reader-toolbar"]');
      const box = (await toolbar.boundingBox()) as BoundingBox;
      expect(
        isHorizontallyContainedInViewport(box, viewport),
        `${viewport.label}: reader toolbar fits horizontally`,
      ).toBe(true);
    }
  });
});

test.describe('Admin dashboard surface across all viewports', () => {
  test('admin book list stays usable at every viewport', async ({ page }) => {
    await demoAdminLogin(page);

    for (const viewport of VIEWPORT_MATRIX) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/admin/books', { waitUntil: 'domcontentloaded' });

      await assertResponsiveBasics(page, `admin books @ ${viewport.label}`);
      await expect(
        page.locator('main#main-content'),
        `${viewport.label}: admin dashboard content visible`,
      ).toBeVisible();
    }
  });
});
