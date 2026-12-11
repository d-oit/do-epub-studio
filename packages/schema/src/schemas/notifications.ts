import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

export const NotificationsListResponseSchema = apiSuccessEnvelope(
  z.object({
    notifications: z.array(
      z.object({
        id: z.string(),
        bookId: z.string(),
        commentId: z.string(),
        parentCommentId: z.string().nullable(),
        type: z.string(),
        message: z.string(),
        readAt: z.string().nullable(),
        createdAt: z.string(),
      }),
    ),
    total: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
  }),
);

export const UnreadCountResponseSchema = apiSuccessEnvelope(
  z.object({
    count: z.number().int().nonnegative(),
  }),
);
