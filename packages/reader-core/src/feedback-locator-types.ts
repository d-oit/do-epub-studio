export interface FeedbackAnchor {
  /** Selected text, 1-5000 chars (validated by the caller). */
  selectedText: string;
  prefix?: string;
  suffix?: string;
  cfi?: string;
}

export type ResolvedFeedbackTarget =
  | {
      status: 'exact' | 'fuzzy' | 'chapter-fallback';
      /** Plain-text offsets into the chapter content. */
      start: number;
      end: number;
      matchText: string;
    }
  | { status: 'unresolvable' };
