import { test, expect, type Page } from '@playwright/test';
import {
  mockReaderApi,
  loginAsReader,
  clickToolbarButton,
  suppressWorkboxErrors,
  EPUB_CONTENT_HOST_SELECTOR,
} from './fixtures';
import { buildScreenReaderEpub } from '@do-epub-studio/testkit';

/**
 * Structural prerequisites for the manual screen-reader acceptance session
 * (issue #1650, GOAP-1017).
 *
 * These tests verify that the DOM/ARIA structure a screen reader depends on
 * is correct BEFORE a human performs the manual NVDA/VoiceOver journey. They
 * are NOT a substitute for the manual session and make no WCAG conformance
 * claim. They catch structural regressions (skipped heading levels, missing
 * frame names, broken focus restoration, unlabeled links) that would otherwise
 * waste the manual tester's time or invalidate their results.
 *
 * The fixture is the deterministic synthetic reflowable EPUB from
 * `@do-epub-studio/testkit` (buildScreenReaderEpub). All content is generated;
 * no private publication text is used.
 */

const SR_EPUB = buildScreenReaderEpub();

/** Poll until the EPUB rendition has produced body text inside the iframe. */
async function waitForRendition(page: Page): Promise<void> {
  await expect
    .poll(() => frameBodyText(page), { timeout: 30000 })
    .not.toBeNull();
}

/** Read the iframe document's body text content. */
function frameBodyText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    return iframe?.contentDocument?.body?.textContent ?? null;
  });
}

test.describe('Screen-reader structural prerequisites (issue #1650)', () => {
  test.beforeEach(async ({ page }) => {
    suppressWorkboxErrors(page);
    await mockReaderApi(page, { epubBuffer: SR_EPUB });
    await loginAsReader(page);
    await waitForRendition(page);
  });

  test('EPUB content iframe has a non-empty accessible name (title)', async ({ page }) => {
    const frame = page.locator(`${EPUB_CONTENT_HOST_SELECTOR} iframe`).first();
    await expect(frame).toBeAttached({ timeout: 30000 });
    await expect(frame).toHaveAttribute('title', /\S/, { timeout: 20000 });
  });

  test('EPUB content iframe is sandboxed without allow-scripts', async ({ page }) => {
    const frame = page.locator(`${EPUB_CONTENT_HOST_SELECTOR} iframe`).first();
    await expect(frame).toBeAttached({ timeout: 30000 });
    const sandbox = await frame.getAttribute('sandbox');
    expect(sandbox).toBeTruthy();
    expect(sandbox).not.toContain('allow-scripts');
  });

  test('keyboard can enter and exit the content frame', async ({ page }) => {
    const frame = page.locator(`${EPUB_CONTENT_HOST_SELECTOR} iframe`).first();
    await expect(frame).toBeAttached({ timeout: 30000 });

    await frame.focus();
    const frameFocused = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.tagName.toLowerCase() === 'iframe';
    });
    expect(frameFocused, 'iframe element can receive focus').toBe(true);

    await page.keyboard.press('Shift+Tab');
    const stillOnIframe = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.tagName.toLowerCase() === 'iframe';
    });
    expect(
      stillOnIframe,
      'Shift+Tab moves focus out of the iframe back to app chrome',
    ).toBe(false);
  });

  test('chapter 1 heading hierarchy has no skipped levels (h1 -> h2 -> h3)', async ({ page }) => {
    const headings = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const doc = iframe?.contentDocument;
      if (!doc) return null;
      return Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((h) => ({
        level: Number(h.tagName.slice(1)),
        text: h.textContent?.trim() ?? '',
      }));
    });

    expect(headings).not.toBeNull();
    if (!headings) return;
    expect(headings.length).toBeGreaterThanOrEqual(4);
    expect(headings[0]?.level).toBe(1);

    for (let i = 1; i < headings.length; i++) {
      const prev = headings[i - 1]?.level ?? 0;
      const curr = headings[i]?.level ?? 0;
      expect(
        curr - prev,
        `heading "${headings[i]?.text}" (h${curr}) skips levels after h${prev}`,
      ).toBeLessThanOrEqual(1);
    }

    expect(headings.filter((h) => h.level === 1)).toHaveLength(1);
  });

  test('all in-content links have discernible accessible text', async ({ page }) => {
    const links = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const doc = iframe?.contentDocument;
      if (!doc) return null;
      return Array.from(doc.querySelectorAll('a[href]')).map((a) => ({
        href: a.getAttribute('href') ?? '',
        text: a.textContent?.trim() ?? '',
        ariaLabel: a.getAttribute('aria-label') ?? '',
      }));
    });

    expect(links).not.toBeNull();
    if (!links) return;
    expect(links.length).toBeGreaterThanOrEqual(2);

    for (const link of links) {
      const hasName = link.text.length > 0 || link.ariaLabel.length > 0;
      expect(hasName, `link to "${link.href}" has no discernible text`).toBe(true);
    }
  });

  test('data table has caption and scoped header cells', async ({ page }) => {
    await clickToolbarButton(page, /Contents/i);
    const contentsDialog = page.getByRole('dialog');
    await expect(contentsDialog).toBeVisible({ timeout: 10000 });

    const chapter2Link = contentsDialog.getByRole('link', { name: /Data and Language/i });
    await expect(chapter2Link).toBeVisible({ timeout: 5000 });
    await chapter2Link.click();

    await expect.poll(() => frameBodyText(page), { timeout: 15000 }).toContain('Rainfall');

    const table = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const t = iframe?.contentDocument?.querySelector('table');
      if (!t) return null;
      return {
        hasCaption: Boolean(t.querySelector('caption')),
        captionText: t.querySelector('caption')?.textContent?.trim() ?? '',
        colHeaders: t.querySelectorAll('th[scope="col"]').length,
        rowHeaders: t.querySelectorAll('th[scope="row"]').length,
        hasThead: Boolean(t.querySelector('thead')),
        hasTbody: Boolean(t.querySelector('tbody')),
      };
    });

    expect(table).not.toBeNull();
    if (!table) return;
    expect(table.hasCaption, 'table has a caption').toBe(true);
    expect(table.captionText.length).toBeGreaterThan(0);
    expect(table.colHeaders).toBeGreaterThanOrEqual(2);
    expect(table.rowHeaders).toBeGreaterThanOrEqual(2);
    expect(table.hasThead).toBe(true);
    expect(table.hasTbody).toBe(true);
  });

  test('language changes are marked with lang attributes', async ({ page }) => {
    await clickToolbarButton(page, /Contents/i);
    const contentsDialog = page.getByRole('dialog');
    await expect(contentsDialog).toBeVisible({ timeout: 10000 });
    const chapter2Link = contentsDialog.getByRole('link', { name: /Data and Language/i });
    await chapter2Link.click();

    await expect.poll(() => frameBodyText(page), { timeout: 15000 }).toContain('Bonjour');

    const langSpans = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const doc = iframe?.contentDocument;
      if (!doc) return null;
      return Array.from(doc.querySelectorAll('[lang]')).map((el) => ({
        tag: el.tagName.toLowerCase(),
        lang: el.getAttribute('lang') ?? '',
      }));
    });

    expect(langSpans).not.toBeNull();
    if (!langSpans) return;
    const langs = langSpans.map((s) => s.lang);
    expect(langs).toContain('fr');
    expect(langs).toContain('de');
  });

  test('informative image has non-empty alt text', async ({ page }) => {
    await clickToolbarButton(page, /Contents/i);
    const contentsDialog = page.getByRole('dialog');
    await expect(contentsDialog).toBeVisible({ timeout: 10000 });
    const chapter3Link = contentsDialog.getByRole('link', { name: /Images and Landmarks/i });
    await chapter3Link.click();

    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const iframe = document.querySelector('iframe');
            return iframe?.contentDocument?.querySelector('img') !== null;
          }),
        { timeout: 15000 },
      )
      .toBe(true);

    const img = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const el = iframe?.contentDocument?.querySelector('img');
      if (!el) return null;
      return {
        alt: el.getAttribute('alt') ?? '',
        src: el.getAttribute('src') ?? '',
      };
    });

    expect(img).not.toBeNull();
    if (!img) return;
    expect(img.alt.length).toBeGreaterThan(0);
  });

  test('contents dialog traps focus and restores it on Escape', async ({ page }) => {
    const contentsBtn = page.getByRole('button', { name: /Contents/i });
    await expect(contentsBtn).toBeVisible({ timeout: 20000 });
    await contentsBtn.focus();
    await expect(contentsBtn).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10000 });

    const focusInDialog = await page.evaluate(() => {
      const el = document.activeElement;
      const dlg = document.querySelector('[role="dialog"]');
      return dlg?.contains(el) ?? false;
    });
    expect(focusInDialog, 'focus moves into the contents dialog').toBe(true);

    await page.keyboard.press('Tab');
    const stillInDialog = await page.evaluate(() => {
      const el = document.activeElement;
      const dlg = document.querySelector('[role="dialog"]');
      return dlg?.contains(el) ?? false;
    });
    expect(stillInDialog, 'Tab keeps focus inside the dialog').toBe(true);

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    const focusRestored = await page.evaluate(() => {
      const el = document.activeElement;
      return Boolean(el?.closest('[data-container-name="reader-toolbar"]'));
    });
    expect(focusRestored, 'focus returns to the toolbar after dialog dismissal').toBe(true);
  });

  test('chapter navigation via contents dialog updates the rendered content', async ({ page }) => {
    const initialText = await frameBodyText(page);
    expect(initialText).toContain('Getting Started');

    await clickToolbarButton(page, /Contents/i);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await dialog.getByRole('link', { name: /Images and Landmarks/i }).click();

    await expect
      .poll(() => frameBodyText(page), { timeout: 15000 })
      .toContain('Images and Landmarks');
  });

  test('lists are proper ul/ol structures with li children', async ({ page }) => {
    const lists = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const doc = iframe?.contentDocument;
      if (!doc) return null;
      const ul = doc.querySelector('ul');
      return {
        hasUl: Boolean(ul),
        ulItemCount: ul?.querySelectorAll(':scope > li').length ?? 0,
      };
    });

    expect(lists).not.toBeNull();
    if (!lists) return;
    expect(lists.hasUl, 'chapter 1 has a ul').toBe(true);
    expect(lists.ulItemCount).toBeGreaterThanOrEqual(3);
  });

  test('publication html element declares a language', async ({ page }) => {
    const lang = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      return iframe?.contentDocument?.documentElement?.getAttribute('lang') ?? '';
    });
    expect(lang).toBeTruthy();
    expect(lang.length).toBeGreaterThanOrEqual(2);
  });
});
