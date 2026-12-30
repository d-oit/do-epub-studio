import { z } from 'zod';
import { EntityTypeSchema } from './common';

export const CspReportSchema = z.object({
  'csp-report': z.object({
    'document-uri': z.string().url().max(2048),
    referrer: z.string().max(2048).optional(),
    'blocked-uri': z.string().max(2048).optional(),
    'violated-directive': z.string().max(1000),
    'effective-directive': z.string().max(1000).optional(),
    'original-policy': z.string().max(4096).optional(),
    disposition: z.enum(['enforce', 'report']).optional(),
    'status-code': z.number().optional(),
    'script-sample': z.string().max(1000).optional(),
  }),
});

export type CspReport = z.infer<typeof CspReportSchema>;

export const AuditQuerySchema = z.object({
  entityType: EntityTypeSchema.optional(),
  entityId: z.string().optional(),
  action: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().positive().max(100).default(50),
  offset: z.coerce.number().int().nonnegative().max(100_000).default(0),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export type AuditQuery = z.infer<typeof AuditQuerySchema>;

export const CatalogQuerySchema = z.object({
  q: z.string().min(1).max(255).optional(),
  author: z.string().min(1).max(255).optional(),
  language: z.string().min(2).max(16).optional(),
  limit: z.coerce.number().int().positive().max(100).default(24),
  offset: z.coerce.number().int().nonnegative().default(0),
});

export type CatalogQuery = z.infer<typeof CatalogQuerySchema>;

export const LibraryQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
  // Opt-in resume ordering (issue #1658): 'recent' preserves the historical
  // creation-time order for every existing caller; 'resume' ranks unfinished
  // books first. Unknown values fail validation.
  sort: z.enum(['recent', 'resume']).default('recent'),
  // Scoped title/author search across all authorized pages (#1691).
  q: z.string().min(1).max(255).optional(),
  // Downloaded-only filter — client-verified local package state (#1691).
  // Server returns all authorized books; the client filters by verified
  // local download state. This param is accepted for forward-compat but
  // the authoritative downloaded-only filtering happens client-side.
  downloaded: z.enum(['true', 'false']).optional(),
});

export type LibraryQuery = z.infer<typeof LibraryQuerySchema>;

export const SearchQuerySchema = z.object({
  q: z.string().min(1).max(500),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const ExportFormatSchema = z.enum(['markdown', 'html', 'epub']);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

export const ExportQuerySchema = z.object({
  format: ExportFormatSchema.default('markdown'),
});

export type ExportQuery = z.infer<typeof ExportQuerySchema>;

export const ExportTextResponseSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    format: z.enum(['markdown', 'html']),
    title: z.string(),
    content: z.string(),
  }),
});
export type ExportTextResponse = z.infer<typeof ExportTextResponseSchema>;

export const ExportEpubResponseSchema = z.object({
  format: z.literal('epub'),
  contentType: z.literal('application/epub+zip'),
  filename: z.literal('annotations.epub'),
});
export type ExportEpubResponse = z.infer<typeof ExportEpubResponseSchema>;

/** Text responses are JSON; EPUB responses use the metadata above with a binary HTTP body. */
export type ExportResponse = ExportTextResponse | ExportEpubResponse;

export const NotificationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  unread: z.enum(['true', 'false']).default('false'),
});

export type NotificationsQuery = z.infer<typeof NotificationsQuerySchema>;

export const ValidateQuerySchema = z.object({
  bookId: z.string().min(1).max(255),
});

export const SignedUrlSchema = z.object({
  expires: z.string().min(1).max(64),
  signature: z.string().min(1).max(255),
});

export const BookIndexSchema = z.object({
  chapters: z.array(
    z.object({
      chapterRef: z.string().min(1).max(500),
      content: z.string(),
    }),
  ),
});

export const UploadCompleteSchema = z.object({
  storageKey: z.string().min(1).max(1024),
  originalFilename: z.string().min(1).max(500),
  mimeType: z.string().max(200).optional(),
  fileSizeBytes: z.number().int().nonnegative().optional(),
  sha256: z.string().max(64).optional(),
  epubVersion: z.string().max(10).optional(),
  validationResults: z
    .object({
      isValid: z.boolean(),
      errors: z.array(z.string().max(1000)),
      warnings: z.array(z.string().max(1000)),
      epubVersion: z.string().max(10).optional(),
    })
    .optional(),
  chapters: z
    .array(
      z.object({
        chapterRef: z.string().min(1).max(500),
        content: z.string(),
      }),
    )
    .optional(),
});

export const RevisionMigrateSchema = z.object({
  chapters: z
    .array(
      z.object({
        chapterRef: z.string().min(1).max(500),
        content: z.string(),
      }),
    )
    .optional(),
});
export type RevisionMigrate = z.infer<typeof RevisionMigrateSchema>;
/**
 * Pagination for reader-state list endpoints (highlights, bookmarks,
 * comments). Defaults reproduce the legacy single-page behavior (first 1000
 * rows) so existing callers keep working without changes.
 */
export const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(1000).default(1000),
  offset: z.coerce.number().int().nonnegative().default(0),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;
