import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

const CatalogBookItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  authorName: z.string().nullable(),
  description: z.string().nullable(),
  language: z.string(),
  coverImageUrl: z.string().nullable(),
  publishedAt: z.string().nullable(),
});

export const CatalogResponseSchema = apiSuccessEnvelope(
  z.object({
    items: z.array(CatalogBookItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    hasMore: z.boolean(),
  }),
);
