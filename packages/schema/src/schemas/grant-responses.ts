import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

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
