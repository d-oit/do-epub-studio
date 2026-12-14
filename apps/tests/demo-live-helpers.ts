import { type Page, expect } from '@playwright/test';

// ---------------------------------------------------------------------------
// Live demo lane helpers.
//
// All live E2E tests run against the advertised Render demo origin via the
// public "Try the demo" buttons (ADR-233/244, GOAP-314). No secrets and no
// route mocks: the Worker demo endpoints and the seeded demo book are the
// system under test.
// ---------------------------------------------------------------------------

export const DEMO_LIVE_URL = process.env.E2E_LIVE_URL || 'https://do-epub-studio.onrender.com';

export const DEMO_BOOK_SLUG = 'demo';

/**
 * Signs in on /login via the public "Try the demo" button and waits for the
 * demo reader route.
 */
export async function demoReaderLogin(page: Page): Promise<void> {
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Try the demo', exact: true }).click();
  await expect(page).toHaveURL(/\/read\/demo$/, { timeout: 20_000 });
  await expect(page.locator('[data-container-name="reader-toolbar"]')).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Signs in on /admin/login via the public "Try admin demo" button and waits
 * for the admin dashboard.
 */
export async function demoAdminLogin(page: Page): Promise<void> {
  await page.goto('/admin/login', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Try admin demo', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/books/, { timeout: 20_000 });
  await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 });
}
