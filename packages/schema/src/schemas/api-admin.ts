import { z } from 'zod';
import { apiSuccessEnvelope } from './api-envelope';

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

export const GrantItemSchema = z.object({
  id: z.string(),
  email: z.string(),
  mode: z.string(),
  commentsAllowed: z.boolean(),
  offlineAllowed: z.boolean(),
  authoringAllowed: z.boolean(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});

export const GrantListResponseSchema = apiSuccessEnvelope(z.array(GrantItemSchema));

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

export const RevisionItemSchema = z.object({
  id: z.string(),
  book_id: z.string(),
  storage_key: z.string(),
  original_filename: z.string(),
  mime_type: z.string(),
  file_size_bytes: z.number(),
  sha256: z.string().nullable(),
  epub_version: z.string().nullable(),
  created_at: z.string(),
});

export const RevisionsListResponseSchema = apiSuccessEnvelope(z.array(RevisionItemSchema));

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

export const ValidationReportResponseSchema = apiSuccessEnvelope(
  z.object({
    revisionId: z.string(),
    bytesSha256: z.string().nullable(),
    validatorVersion: z.string(),
    status: z.string(),
    safetyStatus: z.string(),
    epubVersion: z.string().nullable(),
    groups: z.object({
      errors: z.array(z.record(z.string(), z.unknown())),
      warnings: z.array(z.record(z.string(), z.unknown())),
      information: z.array(z.record(z.string(), z.unknown())),
    }),
    accessibility: z.record(z.string(), z.unknown()),
    remediation: z.record(z.string(), z.unknown()),
    failureCode: z.string().nullable(),
    updatedAt: z.string(),
  }),
);

export const ValidationReportListResponseSchema = apiSuccessEnvelope(
  z.array(
    z.object({
      revisionId: z.string(),
      bytesSha256: z.string().nullable(),
      validatorVersion: z.string(),
      status: z.string(),
      safetyStatus: z.string(),
      epubVersion: z.string().nullable(),
      updatedAt: z.string(),
    }),
  ),
);
