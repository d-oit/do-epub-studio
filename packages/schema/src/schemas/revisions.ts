import { z } from 'zod';
import { apiSuccessEnvelope } from './envelope';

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
