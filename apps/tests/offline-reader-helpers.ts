import { type Page } from '@playwright/test';
import { createMinimalEpub } from './fixtures';

export const TEST_USER = {
  email: 'reader@example.com',
  password: process.env.TEST_PASSWORD || 'test-password',
  bookSlug: 'offline-test',
};

export const LOGIN_RESPONSE = {
  ok: true,
  data: {
    sessionToken: 'offline-session-token',
    book: {
      id: 'book-offline',
      slug: TEST_USER.bookSlug,
      title: 'Offline Test Book',
      authorName: 'Test Author',
    },
    capabilities: {
      canRead: true,
      canComment: true,
      canHighlight: true,
      canBookmark: true,
      canDownloadOffline: true,
      canExportNotes: false,
      canManageAccess: false,
    },
  },
};

export const EPUB_BUFFER = createMinimalEpub(
  [
    {
      id: 'c1',
      href: 'chapter1.xhtml',
      title: 'Chapter 1',
      body: '<p>OFFLINE TEST CONTENT for the offline reader test.</p>',
    },
  ],
  { title: 'Offline Test Book', identifier: 'urn:uuid:offline-test-book' },
);

export const EPUB_URL = 'http://127.0.0.1:0/test/offline-test.epub';

/** Visible text of the rendered epub.js chapter iframe (null before rendition). */
export async function getChapterText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    return iframe?.contentDocument?.body?.textContent ?? null;
  });
}
