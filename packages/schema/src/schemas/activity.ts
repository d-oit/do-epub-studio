import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

export const BookmarkItemSchema = z.object({
  id: z.string(),
  locator: z.record(z.string(), z.unknown()),
  label: z.string().nullable(),
  createdAt: z.string(),
});

export const BookmarkListResponseSchema = apiSuccessEnvelope(z.array(BookmarkItemSchema));

export const BookmarkCreateResponseSchema = apiSuccessEnvelope(BookmarkItemSchema);

export const HighlightItemSchema = z.object({
  id: z.string(),
  chapterRef: z.string().nullable(),
  cfiRange: z.string().nullable(),
  selectedText: z.string(),
  note: z.string().nullable(),
  color: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  anchorStatus: z.string(),
  confidence: z.number(),
  migrationOutcome: z.string().nullable(),
  revisionId: z.string().nullable(),
  originalCfi: z.string().nullable(),
  originalChapterRef: z.string().nullable(),
  originalSelectedText: z.string().nullable(),
});

export const HighlightListResponseSchema = apiSuccessEnvelope(z.array(HighlightItemSchema));

export const HighlightCreateResponseSchema = apiSuccessEnvelope(HighlightItemSchema);

export const HighlightUpdateResponseSchema = apiSuccessEnvelope(
  z.object({
    id: z.string(),
    note: z.string().nullable().optional(),
    color: z.string().optional(),
  }),
);

export const CommentItemSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  isOwn: z.boolean(),
  chapterRef: z.string().nullable(),
  cfiRange: z.string().nullable(),
  selectedText: z.string().nullable(),
  body: z.string(),
  visibility: z.string(),
  status: z.string(),
  parentCommentId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable(),
  anchorStatus: z.string(),
  confidence: z.number(),
  migrationOutcome: z.string().nullable(),
  revisionId: z.string().nullable(),
  originalCfi: z.string().nullable(),
  originalChapterRef: z.string().nullable(),
  originalSelectedText: z.string().nullable(),
});

export const CommentListResponseSchema = apiSuccessEnvelope(z.array(CommentItemSchema));

export const CommentCreateResponseSchema = apiSuccessEnvelope(CommentItemSchema);

export const CommentUpdateResponseSchema = apiSuccessEnvelope(
  z.object({
    id: z.string(),
    body: z.string().optional(),
    status: z.string().optional(),
    visibility: z.string().optional(),
  }),
);
