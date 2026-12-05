import { z } from 'zod';
import { apiSuccessEnvelope } from './api-envelope';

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

const AccessBookSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  authorName: z.string().nullable(),
  visibility: z.string(),
  coverImageUrl: z.string().nullable(),
});

export const AccessRequestResponseSchema = apiSuccessEnvelope(
  z.object({
    sessionToken: z.string(),
    expiresAt: z.string(),
    book: AccessBookSummarySchema,
    capabilities: z.record(z.string(), z.boolean()).optional(),
  }),
);

export const AccessSessionResponseSchema = apiSuccessEnvelope(
  z.object({
    sessionToken: z.string(),
    expiresAt: z.string(),
  }),
);

export const AccessValidateResponseSchema = apiSuccessEnvelope(
  z.object({
    valid: z.boolean(),
    sessionToken: z.string().optional(),
    expiresAt: z.string().optional(),
    book: AccessBookSummarySchema.optional(),
    capabilities: z.record(z.string(), z.boolean()).optional(),
    grantId: z.string().optional(),
    canComment: z.boolean().optional(),
    canDownloadOffline: z.boolean().optional(),
  }),
);

export const AccessValidateAllResponseSchema = apiSuccessEnvelope(
  z.object({
    grantIds: z.array(z.string()),
    revokedBookIds: z.array(z.string()),
  }),
);

export const AcceptInvitationResponseSchema = apiSuccessEnvelope(
  z.object({
    sessionToken: z.string(),
    expiresAt: z.string(),
    email: z.string(),
    role: z.string(),
    book: AccessBookSummarySchema,
    capabilities: z.record(z.string(), z.boolean()),
  }),
);

export const DemoReaderLoginResponseSchema = apiSuccessEnvelope(
  z.object({
    sessionToken: z.string(),
    expiresAt: z.string(),
    book: AccessBookSummarySchema,
    capabilities: z.record(z.string(), z.boolean()),
  }),
);
