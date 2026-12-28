import { test, expect, type Page } from '@playwright/test';
import { createMinimalEpub, loginAsReader, mockReaderApi, suppressWorkboxErrors } from './fixtures';

// ---------------------------------------------------------------------------
// Fixture EPUBs
// ---------------------------------------------------------------------------

/**
 * Chapter with a same-document footnote: a role="doc-noteref" anchor pointing
 * at a role="doc-footnote" aside. The sanitizer keeps `role` (ADR-278
 * shrink-only), so the popover path must detect and extract it.
 */
const FOOTNOTE_EPUB = createMinimalEpub([
  {
    id: 'c1',
    href: 'chapter1.xhtml',
    title: 'Chapter 1',
    body: `<p>Refer to the <a href="#fn1" role="doc-noteref" id="ref1">warp drive</a> for details.</p>
      <aside id="fn1" role="doc-footnote"><p>The warp drive bends spacetime.</p></aside>`,
  },
]);

/** Chapter whose text contains an exact glossary term title. */
const GLOSSARY_EPUB = createMinimalEpub([
  {
    id: 'c1',
    href: 'chapter1.xhtml',
    title: 'Chapter 1',
    body: '<p>The warp threshold is a critical drive value.</p>',
  },
]);

const GLOSSARY_TERM = {
  id: 'g1',
  title: 'Warp threshold',
  content: '<p>The minimum field gradient a drive must sustain.</p>',
  attribution: 'Creator notes',
  updatedAt: '2026-01-01T00:00:00Z',
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * WebKit does not invoke event listeners inside a `sandbox="allow-same-origin"`
 * frame that lacks `allow-scripts` — not even listeners the parent document
 * registers on the frame's own nodes (verified with a minimal srcdoc repro:
 * real clicks fire parent listeners on chromium/firefox, none on webkit).
 * `allow-scripts` is banned by docs/banned-patterns.md, so every parent-side
 * frame interaction (footnote popover, glossary selection, and the
 * pre-existing CFI-link interception) is inert on WebKit/Safari by platform
 * envelope. Record capability caveats rather than weakening the sandbox.
 */
test.skip(
  ({ browserName }) => browserName === 'webkit',
  'WebKit does not dispatch events to parent-registered listeners inside a scripts-disabled sandboxed frame',
);

function getIframeBodyText(page: Page) {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    return iframe?.contentDocument?.body?.textContent ?? null;
  });
}

async function openFootnotePopover(page: Page) {
  await page.frameLocator('iframe').getByRole('link', { name: 'warp drive' }).click();
  const dialog = page.getByRole('dialog', { name: 'Footnote' });
  await expect(dialog).toBeVisible();
  return dialog;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('In-reader footnote popovers (GOAP-1434)', () => {
  test.beforeEach(async ({ page }) => {
    suppressWorkboxErrors(page);
    await mockReaderApi(page, { epubBuffer: FOOTNOTE_EPUB });
    await loginAsReader(page);
    await expect.poll(() => getIframeBodyText(page), { timeout: 20_000 }).toContain('warp drive');
  });

  test('clicking a noteref opens the footnote popover without navigating', async ({ page }) => {
    const hashBefore = await page.evaluate(() => window.location.hash);
    const dialog = await openFootnotePopover(page);
    await expect(dialog.getByRole('paragraph').first()).toContainText(
      'The warp drive bends spacetime.',
    );

    // Position preserved: same chapter text still rendered, same URL hash.
    await expect.poll(() => getIframeBodyText(page)).toContain('Refer to the');
    const hashAfter = await page.evaluate(() => window.location.hash);
    expect(hashAfter).toBe(hashBefore);
  });

  test('keyboard Enter on a noteref opens the popover and Escape returns focus to the frame', async ({
    page,
  }) => {
    // Focus the noteref inside the sandboxed frame, then press Enter — the
    // synthetic click must hit the capture-phase popover handler.
    //
    // The focus call must NOT be guarded by `instanceof HTMLElement`: the
    // link belongs to the iframe's realm, so the parent realm's constructor
    // check is cross-realm and evaluates nondeterministically (observed both
    // true and false for the same element). When it evaluates false the focus
    // call is silently skipped, Enter goes to the parent document, and no
    // click is synthesized — this was the flake. getElementById is already
    // typed HTMLElement | null, so focus() is safe to call directly. The poll
    // only re-issues focus until it lands; every assertion is unchanged.
    await expect
      .poll(
        async () => {
          await page.evaluate(() => {
            const link = document.querySelector('iframe')?.contentDocument?.getElementById('ref1');
            link?.focus();
          });
          return page.evaluate(
            () => document.querySelector('iframe')?.contentDocument?.activeElement?.id === 'ref1',
          );
        },
        { timeout: 10000 },
      )
      .toBe(true);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Footnote' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('paragraph').first()).toContainText(
      'The warp drive bends spacetime.',
    );

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    // Focus restore: the reader frame (or its content) is focused again.
    const focusBackInReader = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      if (document.activeElement === iframe) return true;
      return Boolean(iframe?.contentDocument?.hasFocus());
    });
    expect(focusBackInReader, 'focus must return to the reader frame').toBe(true);
  });

  test('the book iframe sandbox never grants allow-scripts', async ({ page }) => {
    const sandbox = await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      return iframe?.getAttribute('sandbox') ?? null;
    });
    expect(sandbox).toContain('allow-same-origin');
    expect(sandbox).not.toContain('allow-scripts');
  });
});

test.describe('In-reader glossary lookup (GOAP-1434)', () => {
  test.beforeEach(async ({ page }) => {
    suppressWorkboxErrors(page);
    await mockReaderApi(page, { epubBuffer: GLOSSARY_EPUB });
    // Registered after mockReaderApi so it wins over any wildcard route.
    await page.route('**/api/books/*/glossary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: [GLOSSARY_TERM] }),
      });
    });
    await loginAsReader(page);
    await expect
      .poll(() => getIframeBodyText(page), { timeout: 20_000 })
      .toContain('warp threshold');
  });

  test('selecting a glossary term title opens the verified term', async ({ page }) => {
    // Select exactly "warp threshold" inside the frame and fire mouseup —
    // the capture-phase glossary handler matches the term title.
    await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const doc = iframe?.contentDocument;
      const paragraph = [...(doc?.querySelectorAll('p') ?? [])].find((el) =>
        (el.textContent ?? '').includes('warp threshold'),
      );
      const textNode = paragraph?.firstChild;
      if (!doc || !textNode) throw new Error('glossary fixture text not found');
      const range = doc.createRange();
      range.setStart(textNode, 4);
      range.setEnd(textNode, 18);
      const selection = iframe?.contentWindow?.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });

    const dialog = page.getByRole('dialog', { name: 'Warp threshold' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('paragraph').first()).toContainText(
      'The minimum field gradient a drive must sustain.',
    );
    await expect(dialog.getByText(/Creator notes/)).toBeVisible();
  });

  test('unrelated selections do not open the glossary popover', async ({ page }) => {
    await page.evaluate(() => {
      const iframe = document.querySelector('iframe');
      const doc = iframe?.contentDocument;
      const paragraph = doc?.querySelector('p');
      const textNode = paragraph?.firstChild;
      if (!doc || !textNode) throw new Error('glossary fixture text not found');
      const range = doc.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 3); // "The" — not a term title
      const selection = iframe?.contentWindow?.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await expect(page.locator('[data-container-name="footnote-popover"]')).not.toBeVisible();
  });
});
