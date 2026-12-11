import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

export const AdminSessionUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: z.string(),
});

export const AdminLoginResponseSchema = apiSuccessEnvelope(
  z.object({
    token: z.string(),
    user: AdminSessionUserSchema,
  }),
);

export const AdminLoginMfaRequiredResponseSchema = apiSuccessEnvelope(
  z.object({
    mfaRequired: z.literal(true),
    loginTicket: z.string(),
    user: AdminSessionUserSchema,
  }),
);

export const AdminMfaOptionsResponseSchema = apiSuccessEnvelope(
  z.object({
    options: z.record(z.string(), z.unknown()),
  }),
);

export const AdminStepUpResponseSchema = apiSuccessEnvelope(
  z.object({
    token: z.string(),
  }),
);

export const AdminResetCompleteResponseSchema = apiSuccessEnvelope(
  z.object({
    reset: z.literal(true),
  }),
);

export const AdminBookItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  authorName: z.string().nullable(),
  description: z.string().nullable(),
  language: z.string(),
  visibility: z.string(),
  coverImageUrl: z.string().nullable(),
  publishedAt: z.string().nullable(),
});

export const AdminBookListResponseSchema = apiSuccessEnvelope(z.array(AdminBookItemSchema));

export const AdminBookCreateResponseSchema = apiSuccessEnvelope(
  z.object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    uploadUrl: z.string(),
  }),
);

export const AuditEntrySchema = z.object({
  id: z.string(),
  actorEmail: z.string().nullable(),
  entityType: z.string(),
  entityId: z.string(),
  action: z.string(),
  payload: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
});

export const AuditListResponseSchema = apiSuccessEnvelope(
  z.object({
    entries: z.array(AuditEntrySchema),
    total: z.number().int().nonnegative(),
  }),
);

export const AdminStatsResponseSchema = apiSuccessEnvelope(
  z.object({
    totalBooks: z.number(),
    archivedBooks: z.number(),
    activeGrants: z.number(),
    activeSessions: z.number(),
    storageBytes: z.number(),
    recentActivity: z.array(z.object({ action: z.string(), count: z.number() })),
  }),
);

export const AdminInsightsResponseSchema = apiSuccessEnvelope(
  z.array(
    z.object({
      bookId: z.string(),
      totalActiveMinutes: z.number(),
      totalActivePages: z.number(),
      readerCount: z.number(),
      lastActivity: z.string().nullable(),
    }),
  ),
);
