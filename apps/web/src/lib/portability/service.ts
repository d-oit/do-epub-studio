import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { apiRequest } from '../api/core';
import type { LibraryBookResponse } from '@do-epub-studio/shared';
import type { Bookmark, Comment, Highlight, ReadingProgress } from '../../stores/reader';
import type {
  PortabilityEnvelope,
  PortabilityPreferences,
  PortabilityProgress,
  PortabilityScope,
} from '@do-epub-studio/schema';
import {
  buildPortabilityEnvelope,
  stringifyPortabilityEnvelope,
  type PublicationExportSource,
} from './build';

export const LIBRARY_PAGE_SIZE = 50;

export interface BookStateData {
  highlights: Highlight[];
  comments: Comment[];
  bookmarks: Bookmark[];
  progress: ReadingProgress;
}

/** Fetch the full library (paged) with cancellation. */
export async function fetchLibraryBooks(
  token: string,
  signal?: AbortSignal,
): Promise<LibraryBookResponse[]> {
  const books: LibraryBookResponse[] = [];
  let offset = 0;
  while (true) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const page = await apiRequest<{
      items: LibraryBookResponse[];
      hasMore: boolean;
    }>(`/api/books?limit=${LIBRARY_PAGE_SIZE}&offset=${offset}`, {
      method: 'GET',
      token,
      signal,
    });
    books.push(...page.items);
    if (!page.hasMore || page.items.length === 0) break;
    offset += page.items.length;
  }
  return books;
}
/** Reader-state list endpoints page in fixed chunks; fetch every page. */
export const BOOK_STATE_PAGE_SIZE = 1000;

/**
 * Collect all pages of a paginated list endpoint. The endpoint returns a flat
 * array capped at `pageSize`; a short page (or empty one) means we have them
 * all. Without this, large libraries would silently drop later items.
 */
export async function collectPaged<T>(
  pageFetcher: (limit: number, offset: number, signal?: AbortSignal) => Promise<T[]>,
  pageSize: number,
  signal?: AbortSignal,
): Promise<T[]> {
  const items: T[] = [];
  let offset = 0;
  while (true) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const page = await pageFetcher(pageSize, offset, signal);
    items.push(...page);
    if (page.length < pageSize) break;
    offset += page.length;
  }
  return items;
}

/** Fetch one book's reader state (annotations + progress), paged, cancelable. */
export async function fetchBookState(
  bookId: string,
  token: string,
  signal?: AbortSignal,
): Promise<BookStateData> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const [highlights, comments, bookmarks, progress] = await Promise.all([
    collectPaged(
      (limit, offset, sig) =>
        apiRequest<Highlight[]>(`/api/books/${bookId}/highlights?limit=${limit}&offset=${offset}`, {
          method: 'GET',
          token,
          signal: sig,
        }),
      BOOK_STATE_PAGE_SIZE,
      signal,
    ),
    collectPaged(
      (limit, offset, sig) =>
        apiRequest<Comment[]>(`/api/books/${bookId}/comments?limit=${limit}&offset=${offset}`, {
          method: 'GET',
          token,
          signal: sig,
        }),
      BOOK_STATE_PAGE_SIZE,
      signal,
    ),
    collectPaged(
      (limit, offset, sig) =>
        apiRequest<Bookmark[]>(`/api/books/${bookId}/bookmarks?limit=${limit}&offset=${offset}`, {
          method: 'GET',
          token,
          signal: sig,
        }),
      BOOK_STATE_PAGE_SIZE,
      signal,
    ),
    apiRequest<{
      locator: { cfi?: string; chapterRef?: string; selectedText?: string } | null;
      progressPercent: number;
      updatedAt?: string;
      revision?: number;
    }>(`/api/books/${bookId}/progress`, { method: 'GET', token, signal }),
  ]);

  return {
    highlights,
    comments,
    bookmarks,
    progress: {
      locator: progress.locator ?? null,
      progressPercent: progress.progressPercent ?? 0,
      updatedAt: progress.updatedAt ?? null,
      revision: progress.revision ?? 0,
    },
  };
}

function toPortabilityProgress(p: ReadingProgress): PortabilityProgress | null {
  return {
    locator: p.locator
      ? {
          cfi: p.locator.cfi ?? '',
          chapterRef: p.locator.chapterRef,
          selectedText: p.locator.selectedText,
        }
      : null,
    progressPercent: p.progressPercent,
    updatedAt: p.updatedAt,
  };
}

export interface AccountExportSource {
  books: LibraryBookResponse[];
  states: Record<string, BookStateData>;
}

/** Assemble a full-account export source from the library + per-book state. */
export function accountExportSource(data: AccountExportSource): PublicationExportSource[] {
  return data.books.map((book) => {
    const state = data.states[book.id] ?? {
      highlights: [],
      comments: [],
      bookmarks: [],
      progress: { locator: null, progressPercent: 0, updatedAt: null, revision: 0 },
    };
    return {
      bookId: book.id,
      slug: book.slug,
      title: book.title,
      highlights: state.highlights,
      bookmarks: state.bookmarks,
      comments: state.comments,
      progress: toPortabilityProgress(state.progress),
    };
  });
}

export interface ExportOptions {
  token: string;
  scope: PortabilityScope;
  /** for book scope: the single book; for account scope: all library books */
  books: LibraryBookResponse[];
  states: Record<string, BookStateData>;
  /** Reader preferences to embed (account scope only; ignored for book scope). */
  preferences?: PortabilityPreferences;
  includeBookFiles?: boolean;
  signal?: AbortSignal;
  /** optional per-book progress override (e.g. from store) */
  progressOverride?: Record<string, ReadingProgress>;
}

export interface ExportEnvelopeOptions {
  scope: PortabilityScope;
  books: LibraryBookResponse[];
  states: Record<string, BookStateData>;
  /** Reader preferences to embed (account scope only; ignored for book scope). */
  preferences?: PortabilityPreferences;
}

/**
 * Assemble the export envelope (library sources + optional account-scope
 * reader preferences). Book-scope exports never embed preferences, even when
 * one is supplied, matching the restore flow (preferences are account-level).
 */
export async function buildExportEnvelope(
  options: ExportEnvelopeOptions,
): Promise<PortabilityEnvelope> {
  const sources = accountExportSource({ books: options.books, states: options.states });
  return buildPortabilityEnvelope({
    scope: options.scope,
    publications: sources,
    preferences: options.scope === 'account' ? options.preferences : undefined,
  });
}

export interface PackageCompletenessEntry {
  bookId: string;
  slug: string;
  title: string;
  status: 'included' | 'failed' | 'omitted';
  reason?: string;
}

export interface ExportResult {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  /** Issue #1690: explicit per-book package completeness, never silent null. */
  completeness: PackageCompletenessEntry[];
  /** True when every requested book file was included (or none were requested). */
  isComplete: boolean;
}

export async function exportPortabilityArchive(options: ExportOptions): Promise<ExportResult> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const envelope = await buildExportEnvelope({
    scope: options.scope,
    books: options.books,
    states: options.states,
    preferences: options.preferences,
  });
  const json = stringifyPortabilityEnvelope(envelope);

  if (options.includeBookFiles) {
    const entries: Record<string, Uint8Array> = {
      'portability.json': strToU8(json),
    };
    const completeness: PackageCompletenessEntry[] = [];
    for (const book of options.books) {
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const url = await getBookFileUrl(book.id, options.token, options.signal);
      if (!url) {
        completeness.push({
          bookId: book.id,
          slug: book.slug,
          title: book.title,
          status: 'failed',
          reason: 'file-url-unavailable',
        });
        continue;
      }
      try {
        const fileBytes = await fetchBytes(url, options.signal);
        entries[`${book.slug}.epub`] = fileBytes;
        completeness.push({
          bookId: book.id,
          slug: book.slug,
          title: book.title,
          status: 'included',
        });
      } catch (error) {
        if (isAbortError(error)) throw error;
        completeness.push({
          bookId: book.id,
          slug: book.slug,
          title: book.title,
          status: 'failed',
          reason: error instanceof Error ? error.message : 'download-failed',
        });
      }
    }
    const blob = zipSync(entries, { level: 6 });
    const isComplete = completeness.every((e) => e.status === 'included');
    return {
      filename: `do-epub-studio-export-${envelope.exportedAt.slice(0, 10)}.zip`,
      mimeType: 'application/zip',
      bytes: blob,
      completeness,
      isComplete,
    };
  }

  const bytes = new TextEncoder().encode(json);
  return {
    filename: `do-epub-studio-export-${envelope.exportedAt.slice(0, 10)}.json`,
    mimeType: 'application/json',
    bytes,
    completeness: options.books.map((book) => ({
      bookId: book.id,
      slug: book.slug,
      title: book.title,
      status: 'omitted' as const,
      reason: 'files-not-requested',
    })),
    isComplete: true,
  };
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

async function getBookFileUrl(
  bookId: string,
  token: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const data = await apiRequest<{ url: string }>(`/api/books/${bookId}/file-url`, {
      method: 'POST',
      token,
      body: JSON.stringify({}),
      signal,
    });
    return data.url;
  } catch (error) {
    if (isAbortError(error)) throw error;
    return null;
  }
}

async function fetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Failed to fetch book file: ${res.status}`);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

/** Parse an imported file: either a raw JSON envelope or a ZIP bundle. */
export async function parsePortabilityFile(
  file: File | { name: string; bytes: Uint8Array },
): Promise<{
  json: string;
  bookFiles: Map<string, Uint8Array>;
}> {
  let bytes: Uint8Array;

  if (file instanceof File) {
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    bytes = file.bytes;
  }

  const name = file.name ?? '';
  if (name.endsWith('.zip') || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    const entries = unzipSync(bytes);
    const manifest = Object.hasOwn(entries, 'portability.json')
      ? entries['portability.json']
      : undefined;
    if (!manifest) throw new Error('ZIP archive is missing portability.json');
    const json = strFromU8(manifest);
    const bookFiles = new Map<string, Uint8Array>();
    for (const [entryName, data] of Object.entries(entries)) {
      if (entryName.endsWith('/') || entryName === 'portability.json') continue;
      bookFiles.set(entryName, data);
    }
    return { json, bookFiles };
  }

  return { json: new TextDecoder().decode(bytes), bookFiles: new Map() };
}

export { toPortabilityProgress };
