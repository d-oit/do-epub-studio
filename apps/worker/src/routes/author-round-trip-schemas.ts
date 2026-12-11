import { z } from 'zod';

export const ImportEpubBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
});

export const ApplyFeedbackBodySchema = z.object({
  feedbackIds: z.array(z.string().uuid()).min(1).max(50),
  expectedVersion: z.number().int().min(1),
});
