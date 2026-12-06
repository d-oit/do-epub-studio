-- Migration: 0028-book-revision-feedback-provenance
-- Description: Preserve applied editorial feedback on each immutable EPUB revision
-- Created: 2026-11-29

CREATE TABLE IF NOT EXISTS book_revision_feedback (
  revision_id TEXT NOT NULL REFERENCES book_files(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  feedback_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL CHECK (length(chapter_id) BETWEEN 1 AND 100),
  kind TEXT NOT NULL CHECK (kind IN ('suggestion', 'comment')),
  applied_at TEXT NOT NULL,
  PRIMARY KEY (revision_id, feedback_id)
);

CREATE INDEX IF NOT EXISTS idx_book_revision_feedback_book
  ON book_revision_feedback(book_id, revision_id);

CREATE TRIGGER IF NOT EXISTS trg_book_revision_feedback_scope
BEFORE INSERT ON book_revision_feedback
WHEN NOT EXISTS (
  SELECT 1
  FROM book_files revision
  JOIN editorial_feedback feedback ON feedback.book_id = revision.book_id
  WHERE revision.id = NEW.revision_id
    AND revision.book_id = NEW.book_id
    AND feedback.id = NEW.feedback_id
)
BEGIN
  SELECT RAISE(ABORT, 'feedback provenance must match the published revision book');
END;
