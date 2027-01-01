import { z } from 'zod';
import { apiSuccessEnvelope } from './api-envelope';

export const FeedbackKindSchema = z.enum(['comment', 'suggestion']);

export const FeedbackCategorySchema = z.enum([
  'general',
  'grammar',
  'spelling',
  'story',
  'logic',
  'style',
]);

export const FeedbackStatusSchema = z.enum([
  'open',
  'accepted',
  'declined',
  'resolved',
  'withdrawn',
]);

export const FeedbackDispositionSchema = z.enum(['accepted', 'declined', 'resolved', 'open']);

export const FeedbackAnchorSchema = z.object({
  // `book_files.id` is a TEXT primary key (the demo seed uses a deterministic
  // `${slug}-${bookId}-${sha}` id). The route validates that the id belongs to
  // this book, so the wire format only needs a bounded string — requiring a
  // UUID rejected every feedback anchored to the seeded demo file.
  bookFileId: z.string().min(1).max(200).optional(),
  chapterRef: z.string().max(255).optional(),
  cfi: z.string().max(2000).optional(),
  selectedText: z.string().min(1).max(5000),
  prefix: z.string().max(1000).optional(),
  suffix: z.string().max(1000).optional(),
});

export type FeedbackAnchor = z.infer<typeof FeedbackAnchorSchema>;

export const FeedbackCreateSchema = z
  .object({
    kind: FeedbackKindSchema,
    category: FeedbackCategorySchema,
    body: z.string().min(1).max(5000),
    proposedText: z.string().max(5000).optional(),
    anchor: FeedbackAnchorSchema,
    mutationId: z.string().uuid(),
    // Wave 3: {referenceId: revision} pins captured at compose time, so a
    // later reference edit shows the honest "updated since" drift marker.
    referenceRevisions: z.record(z.string(), z.number().int().positive()).optional(),
  })
  .superRefine((value, context) => {
    if (value.kind === 'suggestion' && !value.proposedText) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'proposedText is required for suggestions',
        path: ['proposedText'],
      });
    }
  });

export type FeedbackCreate = z.infer<typeof FeedbackCreateSchema>;

export const FeedbackReplySchema = z.object({
  body: z.string().min(1).max(5000),
});

export type FeedbackReply = z.infer<typeof FeedbackReplySchema>;

export const FeedbackExportSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
});

export type FeedbackExport = z.infer<typeof FeedbackExportSchema>;

export const CreatorAssignSchema = z.object({
  email: z.string().email().max(255),
});

export type CreatorAssign = z.infer<typeof CreatorAssignSchema>;

// Bounded like the comments list convention (plan 212-P4): no unbounded reads.
export const FeedbackListQuerySchema = z.object({
  status: FeedbackStatusSchema.optional(),
  category: FeedbackCategorySchema.optional(),
  kind: z.enum(['comment', 'suggestion']).optional(),
  limit: z.coerce.number().int().positive().max(200).default(100),
  offset: z.coerce.number().int().nonnegative().default(0),
});

export type FeedbackListQuery = z.infer<typeof FeedbackListQuerySchema>;

/**
 * Bulk status update for editorial feedback triage (#1705).
 *
 * Reader-scoped: the route verifies ownership per item, and `withdrawn` is
 * the only status existing reader routes allow a submitter to set (the
 * single-item withdraw handler hardcodes it). Creator dispositions
 * (accepted/declined/resolved/open) stay behind `requireCreator` +
 * `assertLegalFeedbackTransition` on the creator route, so this schema
 * rejects them at the boundary instead of letting a reader self-assign them.
 */
export const FeedbackBulkUpdateSchema = z.object({
  feedbackIds: z
    .array(z.string().uuid())
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'Feedback IDs must be unique'),
  status: z.literal('withdrawn'),
});

export type FeedbackBulkUpdate = z.infer<typeof FeedbackBulkUpdateSchema>;

// ── Wave 3 (COL-03): references & style profile ──────────────────────────

export const ReferenceKindSchema = z.enum([
  'style_excerpt',
  'glossary_term',
  'character_note',
  'fact_note',
  'chronology_note',
  'external_citation',
]);

export const ReferenceOriginSchema = z.enum(['book', 'creator', 'external']);

export const ReferenceCreateSchema = z
  .object({
    kind: ReferenceKindSchema,
    title: z.string().max(255).optional(),
    content: z.string().min(1).max(5000),
    sourceUrl: z.string().url().max(2000).optional(),
    origin: ReferenceOriginSchema,
  })
  .superRefine((value, context) => {
    if (value.origin === 'external' && !value.sourceUrl) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'sourceUrl is required for external references',
        path: ['sourceUrl'],
      });
    }
    if (value.origin !== 'external' && value.sourceUrl) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'sourceUrl is only allowed for external references',
        path: ['sourceUrl'],
      });
    }
  });

export type ReferenceCreate = z.infer<typeof ReferenceCreateSchema>;

export const ReferenceUpdateSchema = z.object({
  title: z.string().max(255).optional(),
  content: z.string().min(1).max(5000).optional(),
  verified: z.boolean().optional(),
});

export type ReferenceUpdate = z.infer<typeof ReferenceUpdateSchema>;

export const ReferenceVerifySchema = z.object({
  verified: z.boolean(),
  evidenceNote: z.string().min(1).max(2000),
});

export type ReferenceVerify = z.infer<typeof ReferenceVerifySchema>;

export const ReferenceListQuerySchema = z.object({
  kind: ReferenceKindSchema.optional(),
  limit: z.coerce.number().int().positive().max(200).default(200),
  offset: z.coerce.number().int().nonnegative().default(0),
});

export type ReferenceListQuery = z.infer<typeof ReferenceListQuerySchema>;

// Reader-facing glossary lookup (GOAP-1434): the route filters to
// kind='glossary_term' AND verified=1 server-side, so the query carries no
// kind/verified controls. `term` is an optional title filter.
export const GlossaryTermQuerySchema = z.object({
  term: z.string().min(1).max(255).optional(),
  limit: z.coerce.number().int().positive().max(200).default(200),
  offset: z.coerce.number().int().nonnegative().default(0),
});

export type GlossaryTermQuery = z.infer<typeof GlossaryTermQuerySchema>;

export const StyleProfileSchema = z.object({
  // `nullish`, not `optional`: GET /style answers null for unset fields, so a
  // client that round-trips the resource it just read sends null — rejecting
  // that made the first approval of a partially-filled profile fail 400.
  language: z.string().max(50).nullish(),
  narrativePerson: z.string().max(100).nullish(),
  tense: z.string().max(100).nullish(),
  dialogueConventions: z.string().max(2000).nullish(),
  dialectNotes: z.string().max(2000).nullish(),
  terminology: z.string().max(5000).nullish(),
  intentionalExceptions: z.string().max(5000).nullish(),
  status: z.enum(['draft', 'approved']),
});

export type StyleProfile = z.infer<typeof StyleProfileSchema>;

export const AnchorStateSchema = z.enum(['unresolved', 'resolved', 'source_changed']);

export type AnchorState = z.infer<typeof AnchorStateSchema>;

// ── Wave 4 (AI-02): cloud assistance consent ─────────────────────────────
//
// Consent-only: recording permission never enables dispatch. Dispatch stays
// refused while no cloud provider is qualified (see the reader-core
// qualification milestones), so this flag models intent, not capability.

export const AssistanceConsentSchema = z.object({
  allowed: z.boolean(),
});

export type AssistanceConsent = z.infer<typeof AssistanceConsentSchema>;

/**
 * Per-dispatch confirmation for cloud editorial assistance (issue #1546).
 *
 * `consentConfirmed` is the explicit per-dispatch acknowledgment from the
 * consent modal — the stored book-level flag alone cannot authorize a send.
 * The optional passages are bounded here so the request budget is enforced
 * before any handler logic runs.
 */
export const ASSISTANCE_MAX_PASSAGE_CHARS = 4_000;
export const ASSISTANCE_MAX_PASSAGES = 20;

export const AssistanceDispatchSchema = z.object({
  consentConfirmed: z.literal(true),
  passages: z
    .array(z.string().max(ASSISTANCE_MAX_PASSAGE_CHARS))
    .max(ASSISTANCE_MAX_PASSAGES)
    .optional(),
});

export type AssistanceDispatch = z.infer<typeof AssistanceDispatchSchema>;

// Cloud dispatch findings (GOAP-1436): the Worker returns only grounding-checked
// story/logic questions. Each span's `quote` is verified as a verbatim substring
// of the dispatched passage at `passageIndex` before the response is built, and
// ungrounded spans are dropped — the response can be empty, never fabricated.
// `explanation` is the reviewer-authored question; no rewrite is ever proposed.
export const AssistanceFindingSpanSchema = z.object({
  passageIndex: z.number().int().min(0),
  quote: z.string().min(1),
});

export const AssistanceFindingSchema = z.object({
  category: z.enum(['story', 'logic']),
  explanation: z.string().min(1).max(2_000),
  spans: z.array(AssistanceFindingSpanSchema).min(1).max(20),
  uncertainty: z.enum(['review_needed', 'insufficient_context']),
});

export const AssistanceDispatchResponseSchema = apiSuccessEnvelope(
  z.object({
    findings: z.array(AssistanceFindingSchema).max(8),
  }),
);

export type AssistanceFinding = z.infer<typeof AssistanceFindingSchema>;
