import { test, expect, type Route, type Request } from '@playwright/test';
import {
  createMinimalEpub,
  loginAsReader,
  mockReaderApi,
  selectReaderPassage,
  suppressWorkboxErrors,
} from './fixtures';
import {
  createLoginResponse,
  decryptQueueItems,
  getChapterText,
  readOfflineDatabase,
  type CommentCreateRequest,
  type ServerCommentDTO,
} from './offline-sync-helpers';

// ---------------------------------------------------------------------------
// Offline Sync: Two-Client Divergence
// ---------------------------------------------------------------------------

test.describe('Offline Sync Divergence (@pwa)', () => {
  test.beforeEach(({ page }) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log(`PAGE ERROR: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      console.log(`PAGE UNCAUGHT ERROR: ${err.message}`);
    });
    suppressWorkboxErrors(page);
  });

  test('@pwa two-client divergence: offline edits in client A and online edits in client B converge deterministically', async ({
    browser,
  }) => {
    const bookSlug = 'sync-conflict-divergence';
    const loginResponse = createLoginResponse(bookSlug);
    const epubBuffer = createMinimalEpub(
      [
        {
          id: 'c1',
          href: 'chapter1.xhtml',
          title: 'Chapter 1',
          body: '<p>TWO CLIENT DIVERGENCE PASSAGE for sync test.</p>',
        },
      ],
      { title: 'Divergence Book', identifier: 'urn:uuid:divergence-book' },
    );
    const epubUrl = `http://127.0.0.1:0/test/${bookSlug}.epub`;

    const sharedComments: ServerCommentDTO[] = [];
    const seenMutations = new Set<string>();

    async function handleCommentsRoute(
      route: Route,
      request: Request,
      isOffline: boolean,
    ): Promise<void> {
      if (isOffline) {
        await route.abort('internetdisconnected');
        return;
      }

      if (request.method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, data: sharedComments }),
        });
        return;
      }

      if (request.method() === 'POST') {
        const body = request.postDataJSON() as CommentCreateRequest;
        const mutationId = body.mutationId ?? `anon-cm-${Date.now()}`;
        let match = sharedComments.find((c) => c.mutationId === mutationId);
        if (!match && !seenMutations.has(mutationId)) {
          seenMutations.add(mutationId);
          const now = new Date().toISOString();
          match = {
            id: `server-cm-${sharedComments.length + 1}`,
            displayName: 'reader',
            isOwn: true,
            chapterRef: body.locator?.chapterRef ?? 'chapter1.xhtml',
            cfiRange: body.locator?.cfi ?? 'epubcfi(/6/4)',
            selectedText: body.locator?.selectedText ?? 'TWO CLIENT DIVERGENCE PASSAGE',
            body: body.body,
            status: 'open',
            visibility: body.visibility ?? 'shared',
            parentCommentId: null,
            createdAt: now,
            updatedAt: now,
            resolvedAt: null,
            mutationId,
          };
          sharedComments.push(match);
        }

        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, data: match }),
        });
        return;
      }

      await route.fallback();
    }

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();

    let isOfflineA = false;
    const isOfflineB = false;

    await mockReaderApi(contextA, {
      bookSlug,
      epubUrl,
      epubBuffer,
      loginResponse,
      includeFeedback: true,
    });
    await mockReaderApi(contextB, {
      bookSlug,
      epubUrl,
      epubBuffer,
      loginResponse,
      includeFeedback: true,
    });

    await contextA.route('**/api/books/*/comments', (route, request) =>
      handleCommentsRoute(route, request, isOfflineA),
    );
    await contextB.route('**/api/books/*/comments', (route, request) =>
      handleCommentsRoute(route, request, isOfflineB),
    );

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    suppressWorkboxErrors(pageA);
    suppressWorkboxErrors(pageB);

    await loginAsReader(pageA, bookSlug);
    await loginAsReader(pageB, bookSlug);

    await expect
      .poll(() => getChapterText(pageA), { timeout: 30000 })
      .toContain('DIVERGENCE PASSAGE');
    await expect
      .poll(() => getChapterText(pageB), { timeout: 30000 })
      .toContain('DIVERGENCE PASSAGE');

    // Context A goes offline and creates a comment
    isOfflineA = true;
    await contextA.setOffline(true);

    await selectReaderPassage(pageA, 'TWO CLIENT DIVERGENCE PASSAGE');
    await pageA
      .locator('[data-container-name="annotation-toolbar"] button')
      .filter({ hasText: /^Comment$/ })
      .click();
    const modalA = pageA.getByRole('dialog', { name: 'Comment' });
    await expect(modalA).toBeVisible();
    await modalA.getByRole('textbox').fill('Offline comment from Client A');
    await modalA.getByRole('button', { name: 'Comment' }).click();
    await expect(modalA).not.toBeVisible();

    // Verify Context A queued the comment locally
    const idbA = await readOfflineDatabase(pageA);
    expect(
      idbA.queue.length,
      'Client A should have at least 1 queued action offline',
    ).toBeGreaterThanOrEqual(1);

    // Context B remains online and creates a competing comment
    await selectReaderPassage(pageB, 'TWO CLIENT DIVERGENCE PASSAGE');
    await pageB
      .locator('[data-container-name="annotation-toolbar"] button')
      .filter({ hasText: /^Comment$/ })
      .click();
    const modalB = pageB.getByRole('dialog', { name: 'Comment' });
    await expect(modalB).toBeVisible();
    await modalB.getByRole('textbox').fill('Online comment from Client B');
    await modalB.getByRole('button', { name: 'Comment' }).click();
    await expect(modalB).not.toBeVisible();

    // Verify server has received Client B's comment
    await expect.poll(() => sharedComments.length, { timeout: 15000 }).toBe(1);
    expect(sharedComments[0]?.body).toBe('Online comment from Client B');

    // Context A reconnects
    isOfflineA = false;
    await contextA.setOffline(false);

    // Context A flushes queue and syncs its offline comment to the server
    await expect
      .poll(() => sharedComments.length, {
        timeout: 20000,
        message: 'Server should hold comments from both Client B and Client A after reconnect',
      })
      .toBe(2);

    const commentBodies = sharedComments.map((c) => c.body);
    expect(commentBodies).toContain('Online comment from Client B');
    expect(commentBodies).toContain('Offline comment from Client A');

    // Verify no duplicate mutation IDs exist
    const mutationIds = sharedComments.map((c) => c.mutationId);
    expect(new Set(mutationIds).size).toBe(2);

    // Verify Context A's annotation sync items have drained
    await expect
      .poll(
        async () => {
          const db = await readOfflineDatabase(pageA);
          const queue = await decryptQueueItems(db.queue, loginResponse.data.sessionToken);
          return queue.filter((item) => item.type === 'annotation').length;
        },
        { timeout: 15000 },
      )
      .toBe(0);

    await contextA.close();
    await contextB.close();
  });
});
