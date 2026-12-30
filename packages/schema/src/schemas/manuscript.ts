import { z } from 'zod';

export const ChapterDraftSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_-]+$/, {
      message: 'Chapter id must be alphanumeric with dashes or underscores',
    }),
  title: z.string().min(1).max(255),
  order: z.number().int().min(0),
  contentHtml: z.string().max(500_000),
  sourceRef: z.string().max(2048).optional(),
});

export type ChapterDraft = z.infer<typeof ChapterDraftSchema>;

export const AccessibilityModeSchema = z.enum(['textual', 'visual', 'auditory', 'tactile']);
export type AccessibilityMode = z.infer<typeof AccessibilityModeSchema>;

export const AccessibilitySufficientModeSchema = z.enum([
  'textual',
  'visual',
  'textual,visual',
  'auditory',
]);
export type AccessibilitySufficientMode = z.infer<typeof AccessibilitySufficientModeSchema>;

export const AccessibilityFeatureSchema = z.enum([
  'structuralNavigation',
  'tableOfContents',
  'alternativeText',
  'longDescription',
  'pageNavigation',
  'readingOrder',
  'displayTransformability',
  'MathML',
  'synchronizedAudioText',
]);
export type AccessibilityFeature = z.infer<typeof AccessibilityFeatureSchema>;

export const AccessibilityHazardSchema = z.enum([
  'none',
  'noFlashingHazard',
  'noMotionSimulationHazard',
  'noSoundHazard',
  'flashing',
  'motionSimulation',
  'sound',
  'unknown',
]);
export type AccessibilityHazard = z.infer<typeof AccessibilityHazardSchema>;

export const AuthorAccessibilityMetadataSchema = z.object({
  accessModes: z.array(AccessibilityModeSchema).min(1).max(4).default(['textual']),
  accessModeSufficient: z
    .array(AccessibilitySufficientModeSchema)
    .min(1)
    .max(4)
    .default(['textual']),
  features: z
    .array(AccessibilityFeatureSchema)
    .max(9)
    .default(['structuralNavigation', 'tableOfContents', 'readingOrder']),
  hazards: z.array(AccessibilityHazardSchema).min(1).max(4).default(['unknown']),
  summary: z.string().trim().max(2000).optional(),
  pageBreakSource: z.string().trim().max(255).optional(),
});

export type AuthorAccessibilityMetadata = z.infer<typeof AuthorAccessibilityMetadataSchema>;

export const AuthorPublicationSchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    creators: z.array(z.string().trim().min(1).max(255)).min(1).max(20).default(['Anonymous']),
    language: z.string().trim().min(2).max(255).default('en'),
    identifier: z.string().trim().min(1).max(255).optional(),
    description: z.string().max(5000).optional(),
    publisher: z.string().max(255).optional(),
    rights: z.string().max(500).optional(),
    accessibility: AuthorAccessibilityMetadataSchema.optional(),
    coverImageAssetId: z.string().uuid().nullable().optional(),
    stylesheetAssetIds: z.array(z.string().uuid()).max(20).default([]),
    chapters: z.array(ChapterDraftSchema).min(1).max(100),
    feedbackProvenance: z
      .array(
        z.object({
          feedbackId: z.string().uuid(),
          chapterId: z.string(),
          appliedAt: z.string(),
          kind: z.enum(['suggestion', 'comment']),
        }),
      )
      .max(500)
      .optional(),
  })
  .superRefine((publication, ctx) => {
    const chapterIds = new Set<string>();
    const chapterOrders = new Set<number>();
    publication.chapters.forEach((chapter, index) => {
      if (chapterIds.has(chapter.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['chapters', index, 'id'],
          message: 'Chapter IDs must be unique',
        });
      }
      if (chapterOrders.has(chapter.order)) {
        ctx.addIssue({
          code: 'custom',
          path: ['chapters', index, 'order'],
          message: 'Chapter order values must be unique',
        });
      }
      chapterIds.add(chapter.id);
      chapterOrders.add(chapter.order);
    });

    if (new Set(publication.stylesheetAssetIds).size !== publication.stylesheetAssetIds.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['stylesheetAssetIds'],
        message: 'Stylesheet asset IDs must be unique',
      });
    }
  });

export type AuthorPublication = z.infer<typeof AuthorPublicationSchema>;

export const ImportEpubBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  previewOnly: z.boolean().optional(),
});
export type ImportEpubBody = z.infer<typeof ImportEpubBodySchema>;

export const PublishManuscriptBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  // Opt-in selection of accepted editorial feedback to include as Web
  // Annotations in the published EPUB (#1703). When absent or empty, the
  // publication remains annotation-free (default).
  feedbackIds: z
    .array(z.string().uuid())
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'Feedback IDs must be unique')
    .optional(),
});
export type PublishManuscriptBody = z.infer<typeof PublishManuscriptBodySchema>;

export const ApplyFeedbackBodySchema = z.object({
  feedbackIds: z
    .array(z.string().uuid())
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'Feedback IDs must be unique'),
  expectedVersion: z.number().int().min(1),
});
export type ApplyFeedbackBody = z.infer<typeof ApplyFeedbackBodySchema>;

export const SaveManuscriptDraftSchema = z.object({
  publication: AuthorPublicationSchema,
  expectedVersion: z.number().int().min(1),
});

export type SaveManuscriptDraft = z.infer<typeof SaveManuscriptDraftSchema>;

export const ManuscriptDraftResponseSchema = z.object({
  bookId: z.string(),
  bookSlug: z.string(),
  publication: AuthorPublicationSchema,
  draftVersion: z.number().int().min(1),
  updatedAt: z.string(),
});

export type ManuscriptDraftResponse = z.infer<typeof ManuscriptDraftResponseSchema>;

export const PublishManuscriptResponseSchema = z.object({
  bookId: z.string(),
  fileId: z.string(),
  revision: z.number().int().min(1),
  sha256: z.string().length(64),
  fileSize: z.number().int().min(0),
  status: z.string(),
});
export const MAX_AUTHOR_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_AUTHOR_STYLESHEET_BYTES = 64 * 1024;
export const MAX_AUTHOR_ASSETS_TOTAL_BYTES = 10 * 1024 * 1024;
export const MAX_AUTHOR_ASSET_COUNT = 50;

export const AuthorAssetMetadataSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  mediaType: z.enum(['image/jpeg', 'image/png', 'image/gif', 'text/css']),
  sizeBytes: z.number().int().positive().max(MAX_AUTHOR_IMAGE_BYTES),
  sha256: z
    .string()
    .length(64)
    .regex(/^[0-9a-f]{64}$/i),
  createdAt: z.string().datetime(),
});

export type AuthorAssetMetadata = z.infer<typeof AuthorAssetMetadataSchema>;

export type PublishManuscriptResponse = z.infer<typeof PublishManuscriptResponseSchema>;
