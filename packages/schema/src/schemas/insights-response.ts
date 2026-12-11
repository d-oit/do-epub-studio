import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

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
