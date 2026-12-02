import { z } from 'zod';

/**
 * EPUB Accessibility 1.1 discovery vocabularies (§2.2), mirrored from
 * `packages/reader-core/src/epub-accessibility-vocab.ts` — the boundary
 * contract for author-declared claims. Values are schema.org terms the
 * accessibility assessor recognizes.
 */
export const ACCESS_MODE_VOCABULARY = ['textual', 'visual', 'auditory', 'tactile'] as const;

export const ACCESSIBILITY_HAZARD_VOCABULARY = [
  'none',
  'flashing',
  'sound',
  'motion',
  'unknown',
] as const;

export const ACCESSIBILITY_FEATURE_VOCABULARY = [
  'alternativeText',
  'annotations',
  'audioDescription',
  'braille',
  'captions',
  'chemML',
  'describedMath',
  'displayTransformability',
  'highContrastDisplay',
  'index',
  'largePrint',
  'latex',
  'longDescription',
  'mathML',
  'noMultiPageRead',
  'printPageNumbers',
  'readingOrder',
  'rubyAnnotations',
  'signLanguage',
  'structuralNavigation',
  'synchronizedAudioText',
  'tableOfContents',
  'tactileGraphic',
  'taggedPDF',
  'timingControl',
  'transcript',
  'ttmlMarkup',
  'unlocked',
] as const;

/** ADR-1017: claims are evidence-scoped — a conformance claim without a recorded evidence note must not be published. */
export const AuthorAccessibilityConformanceSchema = z.object({
  claim: z
    .string()
    .trim()
    .regex(/^EPUB\s+Accessibility\s+\d+(?:\.\d+)*\s-\sWCAG\s+\d+\.\d+\s+Level\s+(?:A|AA|AAA)$/, {
      message:
        'Conformance claim must match "EPUB Accessibility <version> - WCAG <version> Level <A|AA|AAA>"',
    }),
  certifiedBy: z.string().trim().min(1).max(255),
  certifierCredential: z.string().trim().max(500).optional(),
  certifierReport: z.string().trim().url().max(2000).optional(),
  evidence: z.string().trim().min(1).max(2000),
});

export type AuthorAccessibilityConformance = z.infer<typeof AuthorAccessibilityConformanceSchema>;

export const AuthorAccessibilityMetadataSchema = z.object({
  accessModes: z.array(z.enum(ACCESS_MODE_VOCABULARY)).max(4).default([]),
  /** Each entry is one `schema:accessModeSufficient` set, e.g. `"textual"` or `"textual;visual"`. */
  sufficientAccessModes: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[a-z]+(?:;[a-z]+)*$/),
    )
    .max(10)
    .default([]),
  features: z.array(z.enum(ACCESSIBILITY_FEATURE_VOCABULARY)).max(30).default([]),
  hazards: z.array(z.enum(ACCESSIBILITY_HAZARD_VOCABULARY)).max(5).default([]),
  summary: z.string().trim().max(2000).optional(),
  conformance: AuthorAccessibilityConformanceSchema.optional(),
});

export type AuthorAccessibilityMetadata = z.infer<typeof AuthorAccessibilityMetadataSchema>;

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
});

export type ChapterDraft = z.infer<typeof ChapterDraftSchema>;

export const AuthorPublicationSchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    creators: z.array(z.string().trim().min(1).max(255)).min(1).max(20).default(['Anonymous']),
    language: z.string().min(2).max(10).default('en'),
    identifier: z.string().trim().min(1).max(255).optional(),
    description: z.string().max(5000).optional(),
    publisher: z.string().max(255).optional(),
    rights: z.string().max(500).optional(),
    coverImageAssetId: z.string().uuid().nullable().optional(),
    stylesheetAssetIds: z.array(z.string().uuid()).max(20).default([]),
    accessibility: AuthorAccessibilityMetadataSchema.optional(),
    chapters: z.array(ChapterDraftSchema).min(1).max(100),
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

/** Non-blocking pre-publish advisory warning; `code` is a localizable key, `message` the English fallback. */
export const AccessibilityAdvisoryWarningSchema = z.object({
  code: z.string().min(1).max(100),
  message: z.string().min(1).max(500),
});

export const PublishManuscriptResponseSchema = z.object({
  bookId: z.string(),
  fileId: z.string(),
  revision: z.number().int().min(1),
  sha256: z.string().length(64),
  fileSize: z.number().int().min(0),
  status: z.string(),
  accessibilityAdvisory: z
    .object({
      warnings: z.array(AccessibilityAdvisoryWarningSchema).max(50),
      /** `assessAccessibility` verdict for the exact published bytes; never a certification claim. */
      certification: z.enum(['declared', 'not-certified']),
    })
    .optional(),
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
