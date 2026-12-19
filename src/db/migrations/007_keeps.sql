-- Orphans an admin chose to keep: never offered for deletion while listed here.
CREATE TABLE orphan_keeps (
  kind TEXT NOT NULL CHECK (kind IN ('torrent', 'media', 'stray')),
  key TEXT NOT NULL,            -- torrent hash, media file path or stray group path
  label TEXT NOT NULL,          -- what to show if the item is gone from the report
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (kind, key)
);
