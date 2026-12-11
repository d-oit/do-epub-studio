import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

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
