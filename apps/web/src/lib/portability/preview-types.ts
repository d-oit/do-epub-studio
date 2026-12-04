import type { PortabilityEnvelope } from '@do-epub-studio/schema';
import type { InterchangeState } from '../../features/reader/lib/annotation-interchange';

/**
 * Type contract shared by import analysis (`import.ts`) and planning
 * (`plan.ts`). Owned here so the two can never import each other.
 */

export type AnchorQuality = 'exact' | 'weak' | 'unanchored';

export interface PreviewAnnotation {
  kind: 'highlight' | 'bookmark' | 'comment';
  sourceId: string;
  targetId: string;
  anchorQuality: AnchorQuality;
  status: 'new' | 'duplicate' | 'conflict';
}

export interface ReanchorReport {
  exact: number;
  weak: number;
  unanchored: number;
}

export interface PreviewPublication {
  bookId: string;
  title: string;
  progressStatus: 'new' | 'update' | 'identical' | 'skip';
  /** Current server revision of the book's progress (0 when there is none). */
  currentProgressRevision: number;
  annotations: PreviewAnnotation[];
  reanchorReport: ReanchorReport;
}

export interface ReadinessBookState extends InterchangeState {
  progress: {
    locator: { cfi?: string } | null;
    progressPercent: number;
    updatedAt: string | null;
    revision: number;
  } | null;
}

export interface PortabilityPreview {
  envelope: PortabilityEnvelope;
  scope: 'book' | 'account';
  publications: PreviewPublication[];
  /** Books in the archive that are absent from the current library (skipped). */
  missingBooks: Array<{ bookId: string; title: string }>;
  preferences: { present: boolean; identical: boolean } | null;
  summary: {
    totalAnnotations: number;
    newAnnotations: number;
    duplicateAnnotations: number;
    conflictAnnotations: number;
    books: number;
    skippedBooks: number;
  };
}
