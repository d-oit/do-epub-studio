import { z } from 'zod';

/** Reader-managed personal collections (#1692). */

export const CollectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(2000).optional(),
});

export type CollectionCreate = z.infer<typeof CollectionCreateSchema>;

export const CollectionUpdateSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().max(2000).optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});

export type CollectionUpdate = z.infer<typeof CollectionUpdateSchema>;

export const CollectionItemAddSchema = z.object({
  bookId: z.string().uuid(),
  sortOrder: z.number().int().nonnegative().optional(),
});

export type CollectionItemAdd = z.infer<typeof CollectionItemAddSchema>;

export const CollectionResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  sortOrder: z.number(),
  itemCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CollectionResponse = z.infer<typeof CollectionResponseSchema>;
