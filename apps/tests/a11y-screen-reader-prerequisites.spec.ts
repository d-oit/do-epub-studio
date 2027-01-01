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
  await expect.poll(() => frameBodyText(page), { timeout: 30000 }).not.toBeNull();
}

/** Read the iframe document's body text content. */
function frameBodyText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    return iframe?.contentDocument?.body?.textContent ?? null;
  });
}

/**
 * Read the `alt` of the first image in the iframe document, or `null` while the
 * frame document is still unavailable. Polling this value keeps the wait
 * pending until the chapter with the image has actually rendered.
 */
function frameImageAlt(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    return iframe?.contentDocument?.querySelector('img')?.getAttribute('alt') ?? null;
  });
}

/** Upper bound on Tab presses when walking the focus order in one direction. */
const MAX_TAB_STEPS = 40;

/** Whether `document.activeElement` in the app document is the content frame. */
function contentFrameHasFocus(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement?.tagName.toLowerCase() === 'iframe');
}

/**
 * Tab forward from app chrome until the book content frame takes focus.
 *
 * The frame is reached through the browser's natural focus order (no
 * programmatic `focus()` call), because that is how a keyboard or screen-reader
 * user enters the publication. Returns `false` when the frame is unreachable
 * within `MAX_TAB_STEPS`, which would be a real keyboard-access defect.
 */
async function tabIntoContentFrame(page: Page): Promise<boolean> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  for (let step = 0; step < MAX_TAB_STEPS; step++) {
    await page.keyboard.press('Tab');
    if (await contentFrameHasFocus(page)) return true;
  }
  return false;
}

/**
 * Tab forward until focus leaves the book content frame.
 *
 * Guards against the keyboard trap a sandboxed epub.js frame would create if
 * none of its focusable content could hand focus back to the app.
 */
async function tabOutOfContentFrame(page: Page): Promise<boolean> {
  for (let step = 0; step < MAX_TAB_STEPS; step++) {
    await page.keyboard.press('Tab');
    if (!(await contentFrameHasFocus(page))) return true;
  }
  return false;
}

/** `data-container-name` of the element that currently holds focus, if any. */
function activeContainerName(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      (document.activeElement as HTMLElement | null)
        ?.closest('[data-container-name]')
        ?.getAttribute('data-container-name') ?? '',
  );
}

/**
 * Open the contents dialog and activate a chapter entry.
 *
 * `TableOfContents.tsx` renders chapter entries and landmarks as `<button>`
 * inside the `role="dialog"` panel — the panel holds no anchors at all — so
 * entries must be queried by the button role. Querying by link role silently
 * finds nothing and every dependent assertion times out (issue #1650 review).
 */
async function selectChapterFromContents(page: Page, name: RegExp): Promise<void> {
  await clickToolbarButton(page, /Contents/i);
  const contentsDialog = page.getByRole('dialog');
  await expect(contentsDialog).toBeVisible({ timeout: 10000 });
  const chapterEntry = contentsDialog.getByRole('button', { name });
  await expect(chapterEntry).toBeVisible({ timeout: 5000 });
  await chapterEntry.click();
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

    // Entry uses the browser's natural focus order: a keyboard user Tabs from
    // app chrome into the publication, landing on the first in-content link.
    expect(
      await tabIntoContentFrame(page),
      'Tab reaches the EPUB content frame from app chrome',
    ).toBe(true);

    // Forward exit: tabbing past the last in-content focusable stops on the
    // app-owned exit control that follows the content region. Without that
    // control the engines diverge — Chromium falls back to `document.body`
    // while Firefox wraps back into the frame — so both the exit and its
    // destination are asserted here.
    expect(
      await tabOutOfContentFrame(page),
      'tabbing past the last in-content focusable leaves the frame',
    ).toBe(true);

    const exitControl = page.getByTestId('reader-content-exit');
    await expect(exitControl, 'forward Tab reaches the content exit control').toBeFocused();

    // Activating the exit control returns focus to the reader toolbar, so the
    // publication is escapable without a pointer in every engine.
    await page.keyboard.press('Enter');
    expect(
      await activeContainerName(page),
      'activating the exit control restores focus to the reader toolbar',
    ).toBe('reader-toolbar');
    expect(await contentFrameHasFocus(page), 'the exit control leaves the frame').toBe(false);

    // Backward exit: Shift+Tab from the first in-content focusable returns
    // focus to the reader toolbar rather than trapping it in the frame.
    expect(
      await tabIntoContentFrame(page),
      'the content frame is re-entered on a second pass',
    ).toBe(true);
    await page.keyboard.press('Shift+Tab');
    expect(await contentFrameHasFocus(page), 'Shift+Tab leaves the frame').toBe(false);
    expect(await activeContainerName(page), 'Shift+Tab restores focus to the reader toolbar').toBe(
      'reader-toolbar',
    );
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
    await selectChapterFromContents(page, /Data and Language/i);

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
    await selectChapterFromContents(page, /Data and Language/i);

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
    await selectChapterFromContents(page, /Images and Landmarks/i);

    // Poll on the alt value itself so the wait stays pending while the frame
    // document is still unavailable. Polling `querySelector('img') !== null`
    // resolves `undefined !== null` to `true` and would assert nothing.
    await expect.poll(() => frameImageAlt(page), { timeout: 15000 }).not.toBeNull();

    const alt = await frameImageAlt(page);
    expect(alt).not.toBeNull();
    expect(alt?.trim().length ?? 0).toBeGreaterThan(0);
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
    await dialog.getByRole('button', { name: /Images and Landmarks/i }).click();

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
