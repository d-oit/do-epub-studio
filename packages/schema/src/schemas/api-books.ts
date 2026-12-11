import { z } from 'zod';
import { apiSuccessEnvelope } from './api-envelope';

export const BookDetailResponseSchema = apiSuccessEnvelope(
  z.object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    authorName: z.string().nullable(),
    description: z.string().nullable(),
    language: z.string(),
    visibility: z.string(),
    coverImageUrl: z.string().nullable(),
  }),
);

export const BookFileUrlResponseSchema = apiSuccessEnvelope(
  z.object({
    fileId: z.string(),
    url: z.string(),
    expiresAt: z.string(),
    fileSize: z.number(),
    mimeType: z.string(),
  }),
);

export const ProgressResponseSchema = apiSuccessEnvelope(
  z.object({
    locator: z.record(z.string(), z.unknown()).nullable(),
    progressPercent: z.number(),
    updatedAt: z.string().nullable(),
    revision: z.number(),
  }),
);

export const BookmarkItemSchema = z.object({
  id: z.string(),
  locator: z.record(z.string(), z.unknown()),
  label: z.string().nullable(),
  createdAt: z.string(),
});

export const BookmarkListResponseSchema = apiSuccessEnvelope(z.array(BookmarkItemSchema));

export const BookmarkCreateResponseSchema = apiSuccessEnvelope(BookmarkItemSchema);

export const HighlightItemSchema = z.object({
  id: z.string(),
  chapterRef: z.string().nullable(),
  cfiRange: z.string().nullable(),
  selectedText: z.string(),
  note: z.string().nullable(),
  color: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  anchorStatus: z.string(),
  confidence: z.number(),
  migrationOutcome: z.string().nullable(),
  revisionId: z.string().nullable(),
  originalCfi: z.string().nullable(),
  originalChapterRef: z.string().nullable(),
  originalSelectedText: z.string().nullable(),
});

export const HighlightListResponseSchema = apiSuccessEnvelope(z.array(HighlightItemSchema));

export const HighlightCreateResponseSchema = apiSuccessEnvelope(HighlightItemSchema);

export const HighlightUpdateResponseSchema = apiSuccessEnvelope(
  z.object({
    id: z.string(),
    note: z.string().nullable().optional(),
    color: z.string().optional(),
  }),
);

export const CommentItemSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  isOwn: z.boolean(),
  chapterRef: z.string().nullable(),
  cfiRange: z.string().nullable(),
  selectedText: z.string().nullable(),
  body: z.string(),
  visibility: z.string(),
  status: z.string(),
  parentCommentId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable(),
  anchorStatus: z.string(),
  confidence: z.number(),
  migrationOutcome: z.string().nullable(),
  revisionId: z.string().nullable(),
  originalCfi: z.string().nullable(),
  originalChapterRef: z.string().nullable(),
  originalSelectedText: z.string().nullable(),
});

export const CommentListResponseSchema = apiSuccessEnvelope(z.array(CommentItemSchema));

export const CommentCreateResponseSchema = apiSuccessEnvelope(CommentItemSchema);

export const CommentUpdateResponseSchema = apiSuccessEnvelope(
  z.object({
    id: z.string(),
    body: z.string().optional(),
    status: z.string().optional(),
    visibility: z.string().optional(),
  }),
);

export const InsightsResponseSchema = apiSuccessEnvelope(
  z.object({
    totalActiveMinutes: z.number(),
    totalActivePages: z.number(),
    currentStreakDays: z.number(),
    recentActivity: z.array(
      z.object({
        date: z.string(),
        activeMinutes: z.number(),
        activePages: z.number(),
      }),
    ),
  }),
);

export const InterchangeSavedResponseSchema = apiSuccessEnvelope(
  z.object({
    saved: z.literal(true),
  }),
);

export const SearchResultSchema = z.object({
  bookId: z.string(),
  chapterRef: z.string(),
  snippet: z.string(),
  rank: z.number(),
});

export const SearchResponseSchema = apiSuccessEnvelope(
  z.object({
    results: z.array(SearchResultSchema),
    total: z.number(),
    indexed: z.boolean(),
    indexedAt: z.string().nullable().optional(),
    chapterCount: z.number().optional(),
    message: z.string().optional(),
  }),
);

export const NotificationsListResponseSchema = apiSuccessEnvelope(
  z.object({
    notifications: z.array(
      z.object({
        id: z.string(),
        bookId: z.string(),
        commentId: z.string(),
        parentCommentId: z.string().nullable(),
        type: z.string(),
        message: z.string(),
        readAt: z.string().nullable(),
        createdAt: z.string(),
      }),
    ),
    total: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
  }),
);

export const UnreadCountResponseSchema = apiSuccessEnvelope(
  z.object({
    count: z.number().int().nonnegative(),
  }),
);

// Reader glossary DTO (GOAP-1434): provenance fields (sourceUrl, createdBy,
// verified) are intentionally omitted — the reader UI renders the term and
// definition only, and verification is a creator concern.
export const GlossaryTermSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  content: z.string(),
  attribution: z.string().nullable(),
  updatedAt: z.string(),
});

export const GlossaryListResponseSchema = apiSuccessEnvelope(z.array(GlossaryTermSchema));
