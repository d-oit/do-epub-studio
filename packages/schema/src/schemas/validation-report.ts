import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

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
