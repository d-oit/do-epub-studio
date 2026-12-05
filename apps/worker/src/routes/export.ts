import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryAll, queryFirst } from '../db/client';
import { readerAuth } from '../middleware/auth';
import { assertBookAccess } from '../lib/tenant-isolation';
import { getRequestTraceId } from '../lib/api-error';
import { ExportQuerySchema } from '@do-epub-studio/schema';
import { createValidatedAnnotationEpub } from '../lib/epub-annotation-export';
import { epubExportErrorResponse } from './export-epub-error';
import {
  prepareExport,
  generateMarkdownExport,
  generateHtmlExport,
  type HighlightRow,
  type CommentRow,
  type BookmarkRow,
} from './export-render';

/** Maximum rows per entity type to prevent unbounded memory usage on large exports. */
const MAX_EXPORT_ROWS = 10_000;

export const exportRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

/**
 * Build an RFC 5987 attachment disposition with an ASCII-safe fallback stem.
 * The title is stripped of control characters, quotes, backslashes and path
 * separators; a bounded UTF-8 `filename*` carries the readable title.
 */
function exportAttachmentDisposition(title: string): string {
  const stem = sanitizeTitleStem(title);
  const ascii = asciiStem(stem) || 'book';
  return `attachment; filename="${ascii}-annotations.epub"; filename*=UTF-8''${rfc5987Encode(
    `${stem}-annotations.epub`,
  )}`;
}

/**
 * Encode a filename stem so every `filename*` ext-value octet is either an
 * RFC 5987 attr-char or pct-encoded (`encodeURIComponent` exempts `*` and
 * the parentheses/apostrophes that delimit ext-value components).
 */
function rfc5987Encode(value: string): string {
  return encodeURIComponent(value)
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('*', '%2A')
    .replaceAll("'", '%27');
}

function sanitizeTitleStem(title: string): string {
  let out = '';
  for (const character of title) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    if (
      character === '"' ||
      character === '\\' ||
      character === '/' ||
      character === '<' ||
      character === '>' ||
      character === '*'
    ) {
      continue;
    }
    out += character;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 120);
}

function asciiStem(stem: string): string {
  let out = '';
  for (const character of stem) {
    const code = character.charCodeAt(0);
    out += code >= 0x20 && code <= 0x7e ? character : ' ';
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 60);
}

/**
 * GET /api/books/:id/export
 * Export a book's annotations as Markdown, HTML, or a validated EPUB.
 * Requires read access to the book.
 */
exportRouter.get(
  '/books/:id/export',
  readerAuth,
  zValidator('query', ExportQuerySchema),
  async (c) => {
    const bookId = c.req.param('id');
    const { format } = c.req.valid('query');
    const auth = c.get('auth');

    const mismatch = await assertBookAccess(
      c.env,
      auth,
      bookId,
      c.executionCtx,
      getRequestTraceId(c),
    );
    if (mismatch) return mismatch.response;
    if (format === 'epub') {
      try {
        const epub = await createValidatedAnnotationEpub(c.env, bookId, auth.email);
        const book = await queryFirst<{ title: string }>(
          c.env,
          `SELECT title FROM books WHERE id = ?`,
          [bookId],
        );
        return new Response(epub, {
          status: 200,
          headers: {
            'content-type': 'application/epub+zip',
            'content-disposition': exportAttachmentDisposition(book?.title ?? 'Untitled'),
            'cache-control': 'no-store',
            'content-length': String(epub.byteLength),
          },
        });
      } catch (error) {
        const response = epubExportErrorResponse(c, error);
        if (response) return response;
        throw error;
      }
    }

    // The three queries are independent (separate tables, each with its own
    // internal ORDER BY and a bounded LIMIT), so they can run concurrently.
    // Each result is a complete, ordered array — the Markdown/Html generator
    // combines them downstream without relying on cross-query interleaving, so
    // concurrent execution preserves the output exactly.
    const [highlights, comments, bookmarks] = await Promise.all([
      queryAll<HighlightRow>(
        c.env,
        `SELECT id, selected_text, color, note, chapter_ref, cfi_range, created_at
         FROM highlights WHERE book_id = ? AND user_email = ? ORDER BY created_at ASC LIMIT ?`,
        [bookId, auth.email, MAX_EXPORT_ROWS],
      ),
      queryAll<CommentRow>(
        c.env,
        `SELECT id, body, selected_text, chapter_ref, cfi_range, status, parent_comment_id, created_at
         FROM comments WHERE book_id = ? AND user_email = ? AND status != 'deleted' ORDER BY created_at ASC LIMIT ?`,
        [bookId, auth.email, MAX_EXPORT_ROWS],
      ),
      queryAll<BookmarkRow>(
        c.env,
        `SELECT id, label, locator_json, created_at
         FROM bookmarks WHERE book_id = ? AND user_email = ? ORDER BY created_at ASC LIMIT ?`,
        [bookId, auth.email, MAX_EXPORT_ROWS],
      ),
    ]);

    const book = await queryFirst<{ title: string }>(
      c.env,
      `SELECT title FROM books WHERE id = ?`,
      [bookId],
    );

    const bookTitle = book?.title ?? 'Untitled';

    // Prepare (thread) the rows once; each generator is a pure renderer over
    // the prepared data, so neither re-derives the parent/reply structure.
    const data = prepareExport(highlights, comments, bookmarks);

    if (format === 'html') {
      return c.json({
        ok: true,
        data: { format: 'html', title: bookTitle, content: generateHtmlExport(bookTitle, data) },
      });
    }
    return c.json({
      ok: true,
      data: {
        format: 'markdown',
        title: bookTitle,
        content: generateMarkdownExport(bookTitle, data),
      },
    });
  },
);
