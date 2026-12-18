import { test, expect } from '@playwright/test';
import { DEMO_BOOK_SLUG, demoAdminLogin, demoReaderLogin } from './demo-live-helpers';

// ---------------------------------------------------------------------------
// Live demo E2E — Render demo origin (GOAP-314).
//
// These tests run against the LIVE demo deployment (no mocks, no secrets).
// They belong to the dedicated `live-demo` Playwright project and are excluded
// by file from every local/mock project (E2E-02 lane separation). All journeys
// use the public "Try the demo" buttons against the documented demo accounts,
// per GOAP-314: every live test drives the demo from the Render origin.
//
// Usage:
//   E2E_LIVE_URL=https://do-epub-studio.onrender.com \
//   npx playwright test --project=live-demo
// (E2E_LIVE_URL defaults to the advertised Render demo origin.)
// ---------------------------------------------------------------------------

// Serial: all tests share the live demo Worker's per-account rate limiter, so
// parallel demo logins could trip the 423 ACCOUNT_LOCKED lockout mid-suite.
test.describe.configure({ mode: 'serial' });

test.describe('Live demo reader login (Render origin)', () => {
  test('renders the login page with glass morphism card', async ({ page }) => {
    await page.goto(`/login?book=${DEMO_BOOK_SLUG}`);

    const loginCard = page.getByTestId('login-card');
    await expect(loginCard).toBeVisible();

    await expect(page.getByLabel('Email Address')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try the demo', exact: true })).toBeVisible();
  });

  test('renders the feature bullets without any interaction', async ({ page }) => {
    await page.goto(`/login?book=${DEMO_BOOK_SLUG}`);

    // The bullets render twice by design — desktop brand panel + compact
    // mobile block (LOGIN_FEATURE_KEYS is shared; both stay in the DOM at
    // every viewport). Assert the user-facing truth: exactly one visible
    // copy at this viewport, never a strict-mode second element.
    await expect(page.getByText('Responsive EPUB reading').filter({ visible: true })).toHaveCount(
      1,
    );
    await expect(
      page.getByText('Highlights, annotations & bookmarks').filter({ visible: true }),
    ).toHaveCount(1);
    await expect(page.getByText('Offline reading with sync').filter({ visible: true })).toHaveCount(
      1,
    );
  });

  test('renders the mobile brand header and info block on small viewports', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(`/login?book=${DEMO_BOOK_SLUG}`);

    await expect(page.getByTestId('login-brand')).toBeVisible();
    await expect(page.getByTestId('login-about')).toBeVisible();
    // Scoped to the compact block: the same sentence also renders in the
    // desktop brand panel, so a page-wide strict match would see two.
    await expect(page.getByTestId('login-about').getByText(/No signup needed/)).toBeVisible();
  });

  test('password toggle works on the right side', async ({ page }) => {
    await page.goto(`/login?book=${DEMO_BOOK_SLUG}`);

    const passwordInput = page.getByRole('textbox', { name: 'Password' });
    await expect(passwordInput).toHaveAttribute('type', 'password');

    const toggle = page.getByRole('button', { name: 'Show password' });
    const passwordBox = await passwordInput.boundingBox();
    const toggleBox = await toggle.boundingBox();
    expect(passwordBox).not.toBeNull();
    expect(toggleBox).not.toBeNull();
    expect(toggleBox!.x + toggleBox!.width / 2).toBeGreaterThan(
      passwordBox!.x + passwordBox!.width / 2,
    );

    await toggle.click();
    await expect(passwordInput).toHaveAttribute('type', 'text');
    await expect(page.getByRole('button', { name: 'Hide password' })).toBeVisible();

    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'password');
  });

  test('reader link navigates from admin login and back', async ({ page }) => {
    await page.goto(`/login?book=${DEMO_BOOK_SLUG}`);

    const adminLink = page.getByRole('button', { name: /Admin/i });
    await expect(adminLink).toBeVisible();
    await adminLink.click();

    await expect(page).toHaveURL(/\/admin\/login/);

    const readerLink = page.getByRole('button', { name: /Reader/i });
    await expect(readerLink).toBeVisible();
    await readerLink.click();

    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('Live demo reader journey (Render origin)', () => {
  test('demo reader signs in and reaches the demo book', async ({ page }) => {
    await demoReaderLogin(page);
    await expect(page).toHaveURL(new RegExp(`/read/${DEMO_BOOK_SLUG}`));
  });

  test('demo book loads real EPUB content', async ({ page }) => {
    const fileResponse = page.waitForResponse((response) => {
      return response.url().includes('/api/files/') && response.status() === 200;
    });
    await demoReaderLogin(page);
    const file = await fileResponse;
    expect(new URL(file.url()).origin).toBe(new URL(page.url()).origin);

    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Contents', exact: true })
      .getByRole('button', { name: 'Start', exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() => document.querySelector('iframe')?.contentDocument?.body.textContent),
      )
      .toContain('Welcome to the demo');
  });
});

test.describe('Live demo admin journey (Render origin)', () => {
  test('admin demo signs in and reaches the dashboard', async ({ page }) => {
    await page.goto('/admin/login');
    await expect(page.getByTestId('admin-login-card')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try admin demo', exact: true })).toBeVisible();
    await demoAdminLogin(page);
    await expect(page).toHaveURL(/\/admin\/books/);
  });
});

test.describe('Live demo API checks (Render origin)', () => {
  test('health endpoint returns worker JSON', async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toContain('application/json');
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.service).toBe('do-epub-studio-worker');
  });

  test('catalog API is not swallowed by the SPA fallback', async ({ request }) => {
    const response = await request.get('/api/catalog?limit=1');
    expect(response.headers()['content-type']).toContain('application/json');
    const bodyText = await response.text();
    expect(bodyText).not.toContain('<!DOCTYPE html');
    expect(() => JSON.parse(bodyText)).not.toThrow();
  });

  test('access request endpoint returns JSON, never the SPA document', async ({ request }) => {
    const response = await request.post('/api/access/request', { data: {} });
    expect(response.headers()['content-type']).toContain('application/json');
    const bodyText = await response.text();
    expect(bodyText).not.toContain('<!DOCTYPE html');
    const body = JSON.parse(bodyText);
    expect(body).toHaveProperty('ok');
  });
});
