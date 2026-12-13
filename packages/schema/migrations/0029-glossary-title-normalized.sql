-- Migration: 0029-glossary-title-normalized
-- Description: Persisted Unicode-normalized title key for reference lookup
-- (issue #1603). SQLite's lower() folds only ASCII, so lower(title) cannot
-- match non-ASCII queries like 'Überblick' or 'École'. title_normalized is
-- computed by the application's shared normalizer (NFC + locale-independent
-- lowercase) at write time and by scripts/backfill-glossary-title-keys.mjs
-- for existing rows. Rows still NULL keep the legacy lower(title) LIKE read
-- path until backfilled, so the migration stays rollback-compatible. The
-- original `title` column is never modified.
-- Created: 2026-12-14

ALTER TABLE book_references ADD COLUMN title_normalized TEXT;

CREATE INDEX IF NOT EXISTS idx_references_title_normalized
  ON book_references(book_id, kind, title_normalized);
