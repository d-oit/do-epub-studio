import { expect, test, request as playwrightRequest } from '@playwright/test';
import { unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { buildEpubFromSpec, xhtmlDoc } from '@do-epub-studio/testkit';

// Issue #1544 Creator-to-Author round trip: real-stack journey.
//
// Runs against a locally running worker (`wrangler dev`) whose local D1 was
// seeded by `scripts/seed-author-round-trip.mjs`. Unlike the mock suite, this
// spec uses no `page.route` interception: every step goes through the real
// Worker, its local D1, and its local R2 (the seed only provisions identity
// rows — the EPUB itself is uploaded, imported, reviewed, applied and
// republished through the live API).
//
// Journey (all fixed tokens come from the guarded local seed fixture):
//   1. admin uploads a generated EPUB (real admin PUT + upload-complete),
//   2. author imports the published revision into the manuscript draft,
//   3. submitter files a suggestion against the uploaded revision,
//   4. creator accepts it through the disposition endpoint,
//   5. author previews then applies the accepted suggestion on the same
//      draftVersion, and publishes,
//   6. the resulting immutable revision contains the accepted text and the
//      original revision remains.
//
// Skipped unless AUTHOR_ROUND_TRIP_WORKER_URL is set, so the default mock
// suite does not depend on a running worker. Re-run the seed before each run:
// the journey is stateful (draft versions advance) and the seed is idempotent.
// The local Worker also needs a non-empty SESSION_SIGNING_SECRET to serve its
// signed R2 download URLs.

const WORKER_URL = process.env.AUTHOR_ROUND_TRIP_WORKER_URL;
const BOOK_ID = 'roundtrip-book-1';
const ORIGINAL_FILE_NAME = 'round-trip.epub';

const ADMIN_TOKEN = 'roundtrip-admin-session-token';
const AUTHOR_TOKEN = 'roundtrip-author-session-token';
const CREATOR_TOKEN = 'roundtrip-creator-session-token';
const SUBMITTER_TOKEN = 'roundtrip-submitter-session-token';

const ORIGINAL_TEXT = 'quick brown fox';
const PROPOSED_TEXT = 'fast brown fox';
const ORIGINAL_SENTENCE = `The ${ORIGINAL_TEXT} jumps over the lazy dog.`;

function buildRoundTripEpub(): Uint8Array {
  return buildEpubFromSpec({
    version: '3.0',
    title: 'Round Trip Book',
    language: 'en',
    uniqueId: 'roundtrip-book',
    metadataExtras: ['<dc:creator>Seed Author</dc:creator>'],
    chapters: [
      {
        href: 'chapters/chapter1.xhtml',
        title: 'Chapter One',
        body: xhtmlDoc(`<h1>Chapter One</h1><p>${ORIGINAL_SENTENCE}</p>`),
      },
    ],
  });
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function hasText(bytes: Uint8Array, needle: string): boolean {
  const decoder = new TextDecoder();
  return Object.values(unzipSync(bytes)).some((payload) =>
    decoder.decode(payload).includes(needle),
  );
}

test.describe('E2E real-stack: creator-to-author round trip', () => {
  test.skip(!WORKER_URL, 'set AUTHOR_ROUND_TRIP_WORKER_URL to a seeded local worker');

  test('upload → import → accept feedback → preview/apply → publish', async () => {
    const epubBytes = buildRoundTripEpub();

    const admin = await playwrightRequest.newContext({
      baseURL: WORKER_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    const author = await playwrightRequest.newContext({
      baseURL: WORKER_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${AUTHOR_TOKEN}` },
    });
    const creator = await playwrightRequest.newContext({
      baseURL: WORKER_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${CREATOR_TOKEN}` },
    });
    const submitter = await playwrightRequest.newContext({
      baseURL: WORKER_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${SUBMITTER_TOKEN}` },
    });

    try {
      // ── 1. Admin upload of the generated EPUB (real endpoint, real R2) ──
      const uploadRes = await admin.put(`/api/admin/books/${BOOK_ID}/upload`, {
        headers: {
          'Content-Type': 'application/epub+zip',
          'Content-Length': String(epubBytes.byteLength),
        },
        data: Buffer.from(epubBytes),
      });
      expect(uploadRes.status(), 'admin PUT upload').toBe(200);
      const uploadBody = (await uploadRes.json()) as { data: { storageKey: string } };
      expect(uploadBody.data.storageKey).toBeTruthy();

      const uploadCompleteRes = await admin.post(`/api/admin/books/${BOOK_ID}/upload-complete`, {
        data: {
          storageKey: uploadBody.data.storageKey,
          originalFilename: ORIGINAL_FILE_NAME,
          mimeType: 'application/epub+zip',
          fileSizeBytes: epubBytes.byteLength,
          sha256: sha256Hex(epubBytes),
          epubVersion: '3.0',
        },
      });
      expect(uploadCompleteRes.status(), 'admin upload-complete').toBe(201);
      const uploadCompleteBody = (await uploadCompleteRes.json()) as {
        data: { id: string };
      };
      const originalRevisionId = uploadCompleteBody.data.id;
      expect(originalRevisionId).toBeTruthy();

      // ── 2. Author imports the published revision into the draft ──
      const importRes = await author.post(`/api/author/books/${BOOK_ID}/import-epub`, {
        data: { expectedVersion: 1 },
      });
      expect(importRes.status(), 'author import-epub').toBe(200);
      const importBody = (await importRes.json()) as {
        data: { draftVersion: number; publication: { chapters: Array<{ contentHtml: string }> } };
      };
      expect(importBody.data.draftVersion).toBe(2);
      const importedHtml = importBody.data.publication.chapters
        .map((chapter) => chapter.contentHtml)
        .join('');
      expect(importedHtml).toContain(ORIGINAL_SENTENCE);

      // ── 3. Submitter files a suggestion against the uploaded revision ──
      const feedbackRes = await submitter.post(`/api/books/${BOOK_ID}/feedback`, {
        data: {
          kind: 'suggestion',
          category: 'grammar',
          body: `Suggestion: replace "${ORIGINAL_TEXT}" with "${PROPOSED_TEXT}".`,
          proposedText: PROPOSED_TEXT,
          anchor: {
            bookFileId: originalRevisionId,
            chapterRef: 'chapters/chapter1.xhtml',
            selectedText: ORIGINAL_TEXT,
          },
          mutationId: crypto.randomUUID(),
        },
      });
      expect(feedbackRes.status(), 'submitter feedback').toBe(201);
      const feedbackBody = (await feedbackRes.json()) as { data: { id: string } };
      const feedbackId = feedbackBody.data.id;
      expect(feedbackId).toBeTruthy();

      // ── 4. Creator accepts the suggestion ──
      const dispositionRes = await creator.post(
        `/api/creator/books/${BOOK_ID}/feedback/${feedbackId}/disposition`,
        { data: { disposition: 'accepted' } },
      );
      expect(dispositionRes.status(), 'creator disposition').toBe(200);
      const dispositionBody = (await dispositionRes.json()) as { data: { status: string } };
      expect(dispositionBody.data.status).toBe('accepted');

      // ── 5a. Preview on the same draftVersion (read-only) ──
      const previewRes = await author.post(`/api/author/books/${BOOK_ID}/apply-feedback/preview`, {
        data: { feedbackIds: [feedbackId], expectedVersion: 2 },
      });
      expect(previewRes.status(), 'author apply preview').toBe(200);
      const previewBody = (await previewRes.json()) as {
        data: {
          draftVersion: number;
          items: Array<{ feedbackId: string; status: string }>;
        };
      };
      expect(previewBody.data.draftVersion).toBe(2);
      expect(previewBody.data.items).toHaveLength(1);
      expect(previewBody.data.items[0]?.feedbackId).toBe(feedbackId);
      expect(['exact', 'fuzzy']).toContain(previewBody.data.items[0]?.status);

      // ── 5b. Apply the accepted suggestion on the same draftVersion ──
      const applyRes = await author.post(`/api/author/books/${BOOK_ID}/apply-feedback`, {
        data: { feedbackIds: [feedbackId], expectedVersion: 2 },
      });
      expect(applyRes.status(), 'author apply feedback').toBe(200);
      const applyBody = (await applyRes.json()) as {
        data: {
          draftVersion: number;
          applied: Array<{ feedbackId: string }>;
          skipped: Array<{ feedbackId: string; reason: string }>;
        };
      };
      expect(applyBody.data.draftVersion).toBe(3);
      expect(applyBody.data.applied.map((item) => item.feedbackId)).toContain(feedbackId);
      expect(applyBody.data.skipped).toHaveLength(0);

      // Draft reflects the accepted text.
      const manuscriptRes = await author.get(`/api/author/books/${BOOK_ID}/manuscript`);
      expect(manuscriptRes.status()).toBe(200);
      const manuscriptBody = (await manuscriptRes.json()) as {
        data: { draftVersion: number; publication: { chapters: Array<{ contentHtml: string }> } };
      };
      expect(manuscriptBody.data.draftVersion).toBe(3);
      const draftHtml = manuscriptBody.data.publication.chapters
        .map((chapter) => chapter.contentHtml)
        .join('');
      expect(draftHtml).toContain(PROPOSED_TEXT);
      expect(draftHtml).not.toContain(ORIGINAL_TEXT);

      // ── 6. Original revision bytes before publish (immutable snapshot) ──
      const beforeRes = await submitter.post(`/api/books/${BOOK_ID}/file-url`);
      expect(beforeRes.status(), 'reader file before publish').toBe(200);
      const beforeBody = (await beforeRes.json()) as { data: { url: string; fileId: string } };
      expect(beforeBody.data.fileId).toBe(originalRevisionId);
      const beforeFile = await submitter.get(rewriteOrigin(beforeBody.data.url));
      expect(beforeFile.status(), 'original revision download').toBe(200);
      const beforeBytes = new Uint8Array(await beforeFile.body());
      expect(hasText(beforeBytes, ORIGINAL_TEXT)).toBe(true);
      expect(hasText(beforeBytes, PROPOSED_TEXT)).toBe(false);

      // ── 7. Publish the draft as a new immutable revision ──
      const publishRes = await author.post(`/api/author/books/${BOOK_ID}/publish`);
      expect(publishRes.status(), 'author publish').toBe(201);
      const publishBody = (await publishRes.json()) as {
        data: { fileId: string; revision: number; sha256: string };
      };
      const publishedRevisionId = publishBody.data.fileId;
      expect(publishedRevisionId).not.toBe(originalRevisionId);
      expect(publishBody.data.revision).toBe(2);

      // ── 8. Both revisions remain; the newest is the published one ──
      const revisionsRes = await admin.get(`/api/admin/books/${BOOK_ID}/revisions`);
      expect(revisionsRes.status()).toBe(200);
      const revisionsBody = (await revisionsRes.json()) as {
        data: Array<{ id: string; created_at: string; sha256: string | null }>;
      };
      const revisionIds = revisionsBody.data.map((revision) => revision.id);
      expect(revisionIds).toContain(originalRevisionId);
      expect(revisionIds).toContain(publishedRevisionId);
      const originalRevision = revisionsBody.data.find(
        (revision) => revision.id === originalRevisionId,
      );
      const publishedRevision = revisionsBody.data.find(
        (revision) => revision.id === publishedRevisionId,
      );
      expect(originalRevision?.sha256).toBe(sha256Hex(epubBytes));
      expect(publishedRevision?.sha256).toBe(publishBody.data.sha256);
      expect(Date.parse(publishedRevision?.created_at ?? '')).toBeGreaterThanOrEqual(
        Date.parse(originalRevision?.created_at ?? ''),
      );

      // ── 9. The resulting immutable revision contains the accepted text ──
      const afterRes = await submitter.post(`/api/books/${BOOK_ID}/file-url`);
      expect(afterRes.status(), 'reader file after publish').toBe(200);
      const afterBody = (await afterRes.json()) as { data: { url: string; fileId: string } };
      expect(afterBody.data.fileId).toBe(publishedRevisionId);
      const afterFile = await submitter.get(rewriteOrigin(afterBody.data.url));
      expect(afterFile.status(), 'published revision download').toBe(200);
      const afterBytes = new Uint8Array(await afterFile.body());
      expect(hasText(afterBytes, PROPOSED_TEXT)).toBe(true);
      expect(hasText(afterBytes, ORIGINAL_TEXT)).toBe(false);
      // Reimporting the latest revision verifies feedback provenance survived republishing.
      const provenanceImportRes = await author.post(`/api/author/books/${BOOK_ID}/import-epub`, {
        data: { expectedVersion: 3 },
      });
      expect(provenanceImportRes.status(), 'reimport published revision').toBe(200);
      const provenanceImportBody = (await provenanceImportRes.json()) as {
        data: {
          draftVersion: number;
          publication: {
            feedbackProvenance?: Array<{ feedbackId: string; chapterId: string; kind: string }>;
          };
        };
      };
      expect(provenanceImportBody.data.draftVersion).toBe(4);
      expect(provenanceImportBody.data.publication.feedbackProvenance).toContainEqual(
        expect.objectContaining({ feedbackId, chapterId: 'ch1', kind: 'suggestion' }),
      );
    } finally {
      await admin.dispose();
      await author.dispose();
      await creator.dispose();
      await submitter.dispose();
    }
  });
});

/** Signed URLs embed APP_BASE_URL; only the origin depends on the deployment. */
function rewriteOrigin(signedUrl: string): string {
  const url = new URL(signedUrl);
  const worker = new URL(WORKER_URL);
  url.protocol = worker.protocol;
  url.host = worker.host;
  return url.toString();
}
