-- Migration: 0030-bounded-search-indexing
-- Description: Add status and generation tracking for bounded, resumable search indexing (#1708)
-- Created: 2026-12-30

-- Add status tracking to book_search_index (regular table, ALTER-safe).
-- status: 'indexing' | 'complete' | 'failed' | 'stale'
-- generation: monotonically increasing version; late workers from older
--   generations cannot overwrite newer index rows. The FTS5 virtual table
--   (book_content_fts) is not altered — generation isolation is enforced
--   at the application layer via delete-then-insert statements guarded by
--   the claimed generation.
ALTER TABLE book_search_index ADD COLUMN status TEXT NOT NULL DEFAULT 'complete';
ALTER TABLE book_search_index ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
-- SQLite rejects a non-constant default (a parenthesized expression such as
-- datetime('now')) on ADD COLUMN whenever the table already contains rows,
-- so the column is added with a constant default and existing rows are
-- backfilled here. Application writes always set updated_at explicitly.
ALTER TABLE book_search_index ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE book_search_index SET updated_at = datetime('now');
