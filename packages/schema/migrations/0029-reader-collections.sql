-- Migration: 0029-reader-collections
-- Description: Reader-managed personal collections/shelves (#1692)
-- Created: 2026-12-30

-- Personal collections owned by individual readers. Separate from
-- staff-curated collections; reader-owned with per-user authorization.
CREATE TABLE IF NOT EXISTS reader_collections (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) >= 1 AND length(name) <= 255),
  description TEXT CHECK(description IS NULL OR length(description) <= 2000),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reader_collections_user ON reader_collections(user_email);

-- Membership junction: which books belong to which collection.
-- book_id references books(id); authorization is enforced at query time
-- through the existing grant system, not duplicated here.
CREATE TABLE IF NOT EXISTS reader_collection_items (
  collection_id TEXT NOT NULL REFERENCES reader_collections(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (collection_id, book_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_items_book ON reader_collection_items(book_id);
